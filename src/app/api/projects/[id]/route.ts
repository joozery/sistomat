import { NextRequest, NextResponse } from 'next/server'
import { getClientPromise } from '@/lib/mongodb'
import { emitRealtimeUpdate } from '@/lib/socket-server'
import { createNotification } from '@/lib/notify'
import jwt from 'jsonwebtoken'
import { parseJobMarker, type JobMarker } from '@/lib/job-markers'
import { filesFromSnapshots, TRASH_RETENTION_DAYS } from '@/lib/trash'
import { isWorkOrderCode } from '@/lib/job-hierarchy'

const JWT_SECRET = process.env.JWT_SECRET!

type ProcessSnapshot = {
  process?: string
  next_confirmed_at?: string | Date | null
}

function parseHierarchy(code: string) {
  const match = code.match(/^([A-Z]+-\d{3,4})(?:-(\d{3}))?(?:-(\d{2,3}))?$/)
  if (!match) return { level1: code, level2: null, level3: null }
  return {
    level1: match[1],
    level2: match[2] ? `${match[1]}-${match[2]}` : null,
    level3: match[3] ? code : null,
  }
}

function rewriteDescendantCode(code: string, oldParent: string, newParent: string): string {
  if (code === oldParent) return newParent
  const oldWithJ = `J${oldParent}`
  if (code.startsWith(oldWithJ)) return `J${newParent}${code.slice(oldWithJ.length)}`
  if (code.startsWith(`${oldParent}-`)) return `J${newParent}${code.slice(oldParent.length)}`
  return code
}

function getToken(req: NextRequest): string | null {
  const auth = req.headers.get('Authorization')
  if (auth?.startsWith('Bearer ')) return auth.slice(7)
  return req.cookies.get('auth_token')?.value ?? null
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const token = getToken(req)
    if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 })
    jwt.verify(token, JWT_SECRET)

    const { id } = await params
    if (!isWorkOrderCode(id)) {
      return NextResponse.json({ message: `รหัสงาน "${id}" เป็น Job กลาง ไม่ใช่ใบงาน` }, { status: 404 })
    }
    const client = await getClientPromise()
    const db = client.db('sistomat')

    const project = await db.collection('projects').findOne({ project_id: id })
    if (!project) {
      return NextResponse.json({ message: `ไม่พบใบงาน "${id}"` }, { status: 404 })
    }

    let quantity = project.quantity
    let isPrinted = project.is_printed
    let printedAt = project.printed_at
    let jobNote = project.job_note
    let receivedDate = project.received_date

    if (quantity == null || isPrinted == null || !jobNote || !receivedDate) {
      const jobDoc = await db.collection('jobs').findOne({ job_code: id }, { projection: { quantity: 1, is_printed: 1, printed_at: 1, job_note: 1, received_date: 1 } })
      if (quantity == null && jobDoc?.quantity != null) {
        quantity = jobDoc.quantity
      }
      if (isPrinted == null && jobDoc?.is_printed != null) {
        isPrinted = jobDoc.is_printed
        printedAt = jobDoc.printed_at
      }
      if (!jobNote && jobDoc?.job_note) {
        jobNote = jobDoc.job_note
      }
      if (!receivedDate && jobDoc?.received_date) {
        receivedDate = jobDoc.received_date
      }
    }

    return NextResponse.json({
      ...project,
      job_note: jobNote,
      quantity,
      is_printed: Boolean(isPrinted),
      printed_at: printedAt,
      received_date: receivedDate,
      _id: project._id.toString()
    })
  } catch (e) {
    console.error('GET /api/projects/[id]:', e)
    return NextResponse.json({ message: 'เกิดข้อผิดพลาด' }, { status: 500 })
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const token = getToken(req)
    if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 })
    const auth = jwt.verify(token, JWT_SECRET) as { role?: string; username?: string }

    const { id } = await params
    const body = await req.json()
    const { processes, status, qc, coating, flags, cancel_job: cancelJob, reopen_cancel: reopenCancel, repeat } = body
    const marker = body.marker === undefined ? undefined : parseJobMarker(body.marker)
    if (marker === null) return NextResponse.json({ message: 'กรุณาระบุเหตุผล Reject / Rework ไม่เกิน 500 ตัวอักษร' }, { status: 400 })

    const client = await getClientPromise()
    const db = client.db('sistomat')

    const currentProject = await db.collection('projects').findOne({ project_id: id })
    if (!currentProject) {
      return NextResponse.json({ message: `ไม่พบใบงาน "${id}"` }, { status: 404 })
    }

    const normalizedRole = String(auth.role ?? '').trim().toLowerCase()
    const canManageCancellation = normalizedRole === 'superadmin'

    if (repeat !== undefined) {
      if (normalizedRole !== 'superadmin') {
        return NextResponse.json({ message: 'เฉพาะ Superadmin เท่านั้นที่ Repeat ใบงานได้' }, { status: 403 })
      }
      const reason = typeof repeat?.reason === 'string' ? repeat.reason.trim() : ''
      if (!reason || reason.length > 500) {
        return NextResponse.json({ message: 'กรุณาระบุเหตุผล Repeat ไม่เกิน 500 ตัวอักษร' }, { status: 400 })
      }
      const entry = { reason, created_at: new Date().toISOString(), actor: auth.username ?? '' }
      const repeatUpdate: any = {
        $set: {
          status: 'กำลังดำเนินการ',
          'flags.awaiting_finish_decision': false,
          'flags.has_repeat': true,
          updated_at: new Date(),
        },
        $push: { repeat_history: entry },
      }
      await db.collection('projects').updateOne({ project_id: id }, repeatUpdate)
      await db.collection('jobs').updateMany({ job_code: id }, { $set: { status: 'กำลังดำเนินการ' } })
      emitRealtimeUpdate()
      return NextResponse.json({ status: 'กำลังดำเนินการ', repeat_history: entry })
    }

    if (body.rename_project !== undefined) {
      if (normalizedRole === 'user' || normalizedRole === 'ช่าง') {
        return NextResponse.json({ message: 'ไม่มีสิทธิ์แก้ไขรหัสโปรเจกต์' }, { status: 403 })
      }

      const newProjectId = typeof body.rename_project?.new_project_id === 'string'
        ? body.rename_project.new_project_id.trim().toUpperCase()
        : ''
      if (!/^[A-Z]+-\d{3,4}$/.test(newProjectId)) {
        return NextResponse.json({ message: 'รูปแบบรหัส Job ใหญ่ไม่ถูกต้อง' }, { status: 400 })
      }
      if (newProjectId === id) {
        return NextResponse.json({ message: 'รหัสใหม่ต้องแตกต่างจากรหัสเดิม' }, { status: 400 })
      }

      const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const descendantRegex = `^J?${escapedId}(?:-|$)`
      const sourceFilter = {
        $or: [
          { project_id: id },
          { project_id: { $regex: descendantRegex, $options: 'i' } },
          { level1: { $in: [id, `J${id}`] } },
        ],
      }

      const [projectDocs, jobDocs] = await Promise.all([
        db.collection('projects').find(sourceFilter).project({ project_id: 1, level1: 1, level2: 1, level3: 1 }).toArray(),
        db.collection('jobs').find({
          $or: [
            { job_code: id },
            { job_code: { $regex: descendantRegex, $options: 'i' } },
            { level1: { $in: [id, `J${id}`] } },
          ],
        }).project({ job_code: 1, level1: 1, level2: 1, level3: 1 }).toArray(),
      ])

      const projectRenames = projectDocs.map((doc) => {
        const nextCode = rewriteDescendantCode(String(doc.project_id), id, newProjectId)
        return { doc, nextCode, hierarchy: parseHierarchy(nextCode) }
      })
      const jobRenames = jobDocs.map((doc) => {
        const nextCode = rewriteDescendantCode(String(doc.job_code), id, newProjectId)
        return { doc, nextCode, hierarchy: parseHierarchy(nextCode) }
      })
      const targetCodes = [...projectRenames.map((item) => item.nextCode), ...jobRenames.map((item) => item.nextCode)]
      const [projectConflicts, jobConflicts] = await Promise.all([
        db.collection('projects').find({ project_id: { $in: targetCodes }, _id: { $nin: projectDocs.map((doc) => doc._id) } }).project({ project_id: 1 }).toArray(),
        db.collection('jobs').find({ job_code: { $in: targetCodes }, _id: { $nin: jobDocs.map((doc) => doc._id) } }).project({ job_code: 1 }).toArray(),
      ])
      if (projectConflicts.length > 0 || jobConflicts.length > 0) {
        return NextResponse.json({ message: 'รหัสใหม่หรือรหัส Job ย่อยซ้ำกับข้อมูลเดิมในระบบ' }, { status: 409 })
      }
      if (projectRenames.length === 0) {
        return NextResponse.json({ message: 'ไม่พบข้อมูล Job ที่ต้องเปลี่ยนรหัส' }, { status: 404 })
      }

      const quotationRenames = projectRenames
        .filter(({ doc, hierarchy }) => typeof doc.level2 === 'string' && hierarchy.level2 && doc.level2 !== hierarchy.level2)
        .map(({ doc, hierarchy }) => ({ oldCode: String(doc.level2), newCode: hierarchy.level2 as string }))
      const quotationOperations = quotationRenames.map(({ oldCode, newCode }) => ({
        updateOne: { filter: { code: oldCode }, update: { $set: { code: newCode, updated_at: new Date() } } },
      }))

      await Promise.all([
        db.collection('projects').bulkWrite(projectRenames.map(({ doc, nextCode, hierarchy }) => ({
          updateOne: { filter: { _id: doc._id }, update: { $set: { project_id: nextCode, ...hierarchy, updated_at: new Date() } } },
        }))),
        db.collection('jobs').bulkWrite(jobRenames.map(({ doc, nextCode, hierarchy }) => ({
          updateOne: { filter: { _id: doc._id }, update: { $set: { job_code: nextCode, ...hierarchy, updated_at: new Date() } } },
        }))),
        quotationOperations.length > 0 ? db.collection('quotations').bulkWrite(quotationOperations) : Promise.resolve(),
      ])

      return NextResponse.json({
        message: 'เปลี่ยนรหัสโปรเจกต์และ Job ย่อยสำเร็จ',
        old_project_id: id,
        new_project_id: newProjectId,
        projects_updated: projectRenames.length,
        jobs_updated: jobRenames.length,
        quotations_updated: quotationOperations.length,
      })
    }

    if (cancelJob !== undefined) {
      if (!canManageCancellation) return NextResponse.json({ message: 'ไม่มีสิทธิ์ยกเลิกใบงานทั้งใบ' }, { status: 403 })
      const reason = typeof cancelJob?.reason === 'string' ? cancelJob.reason.trim() : ''
      if (!reason) return NextResponse.json({ message: 'กรุณาระบุเหตุผลการยกเลิก' }, { status: 400 })
      if (currentProject.status === 'ยกเลิกงาน') {
        return NextResponse.json({ message: 'ใบงานนี้ถูกยกเลิกแล้ว' }, { status: 409 })
      }

      const cancelledAt = new Date().toISOString()
      const stoppedProcesses = Array.isArray(currentProject.processes)
        ? currentProject.processes.map((process: Record<string, unknown>) => ({
            ...process,
            workers: Array.isArray(process.workers)
              ? process.workers.map((worker: Record<string, unknown>) => (
                  worker.worker_id && worker.start_time && !worker.stop_time
                    ? { ...worker, stop_time: cancelledAt, stop_reason: 'ยกเลิกใบงาน' }
                    : worker
                ))
              : process.workers,
          }))
        : currentProject.processes

      const cancellation = {
        reason,
        cancelled_by: auth.username ?? '',
        cancelled_at: cancelledAt,
        previous_status: String(currentProject.status ?? 'กำลังดำเนินการ'),
      }
      await db.collection('projects').updateOne(
        { project_id: id },
        { $set: {
          status: 'ยกเลิกงาน',
          processes: stoppedProcesses,
          cancellation,
          'flags.cancelled': true,
          'flags.awaiting_finish_decision': false,
          updated_at: new Date(),
        } },
      )
      await db.collection('jobs').updateMany({ job_code: id }, { $set: { status: 'ยกเลิกงาน', cancellation } })
      emitRealtimeUpdate()
      return NextResponse.json({ message: 'ยกเลิกใบงานสำเร็จ', status: 'ยกเลิกงาน', processes: stoppedProcesses, cancellation })
    }

    if (reopenCancel === true) {
      if (normalizedRole !== 'superadmin') return NextResponse.json({ message: 'เฉพาะ Superadmin เท่านั้นที่เปิดใบงานที่ยกเลิกแล้วได้' }, { status: 403 })
      if (currentProject.status !== 'ยกเลิกงาน') return NextResponse.json({ message: 'ใบงานนี้ไม่ได้อยู่ในสถานะยกเลิกงาน' }, { status: 409 })
      const previousStatus = typeof currentProject.cancellation?.previous_status === 'string'
        ? currentProject.cancellation.previous_status
        : 'กำลังดำเนินการ'
      const reopenedAt = new Date().toISOString()
      await db.collection('projects').updateOne(
        { project_id: id },
        { $set: {
          status: previousStatus === 'ยกเลิกงาน' ? 'กำลังดำเนินการ' : previousStatus,
          'flags.cancelled': false,
          'cancellation.reopened_by': auth.username ?? '',
          'cancellation.reopened_at': reopenedAt,
          updated_at: new Date(),
        } },
      )
      await db.collection('jobs').updateMany({ job_code: id }, { $set: { status: previousStatus === 'ยกเลิกงาน' ? 'กำลังดำเนินการ' : previousStatus, 'cancellation.reopened_by': auth.username ?? '', 'cancellation.reopened_at': reopenedAt } })
      emitRealtimeUpdate()
      return NextResponse.json({ message: 'เปิดใบงานกลับมาใช้งานสำเร็จ', status: previousStatus === 'ยกเลิกงาน' ? 'กำลังดำเนินการ' : previousStatus })
    }

    if (currentProject.status === 'ยกเลิกงาน') {
      return NextResponse.json({ message: 'ใบงานนี้ถูกยกเลิกแล้ว ไม่สามารถแก้ไขหรือดำเนินการต่อได้' }, { status: 409 })
    }

    if (marker) {
      // Append atomically, retaining previous rounds and unrelated flags.
      // Repeating the same request after a lost response must not add a second round.
      const projects = db.collection<{ project_id: string; marker_history?: JobMarker[]; flags?: Record<string, boolean>; updated_at?: Date }>('projects')
      const updated = await projects.findOneAndUpdate(
        { project_id: id, 'marker_history.id': { $ne: marker.id } },
        { $push: { marker_history: { ...marker, created_at: new Date().toISOString() } },
          $set: { [`flags.has_${marker.type}`]: true, updated_at: new Date() } },
        { returnDocument: 'after', projection: { flags: 1, marker_history: 1 } },
      )
      const result = updated ?? await projects.findOne({ project_id: id }, { projection: { flags: 1, marker_history: 1 } })
      if (!result) return NextResponse.json({ message: 'ไม่พบใบงาน' }, { status: 404 })
      return NextResponse.json({ flags: result.flags, marker_history: result.marker_history })
    }

    const before = currentProject

    const update: Record<string, unknown> = { updated_at: new Date() }
    if (processes !== undefined) update.processes = processes
    if (status !== undefined) update.status = status
    if (qc !== undefined) update.qc = qc
    if (coating !== undefined) update.coating = typeof coating === 'string' ? coating : ''
    if (flags !== undefined) {
      // A barcode may update one flag; retain Hold/Rework and other existing flags.
      if (!flags || typeof flags !== 'object' || Array.isArray(flags)) {
        return NextResponse.json({ message: 'Invalid flags' }, { status: 400 })
      }
      for (const [key, value] of Object.entries(flags)) {
        if (!/^[a-z_]+$/.test(key) || typeof value !== 'boolean') {
          return NextResponse.json({ message: 'Invalid flags' }, { status: 400 })
        }
        update[`flags.${key}`] = value
      }
    }

    const updateOperation: Record<string, unknown> = { $set: update }
    if ((status === 'รับงาน' || status === 'ไม่รับงาน') && currentProject.status !== status) {
      updateOperation.$push = {
        finish_history: {
          status,
          created_at: new Date().toISOString(),
          actor: auth.username ?? '',
        },
      }
    }
    const result = await db
      .collection('projects')
      .updateOne({ project_id: id }, updateOperation)

    if (result.matchedCount === 0) {
      return NextResponse.json({ message: `ไม่พบใบงาน "${id}"` }, { status: 404 })
    }

    // sync status to jobs collection so job-list page shows latest status
    if (status !== undefined) {
      await db.collection('jobs').updateMany({ job_code: id }, { $set: { status } })
    }

    // notify realtime page clients immediately
    if (processes !== undefined) emitRealtimeUpdate()

    // real notification triggers (fire-and-forget)
    const dwgName = before?.dwg_name ? ` (${before.dwg_name})` : ''

    // Notify only when the process immediately before QC has just been completed.
    // Comparing the stored and submitted timestamps prevents duplicate notifications
    // when the same project data is saved again.
    if (Array.isArray(processes)) {
      const previousProcesses = Array.isArray(before?.processes)
        ? (before.processes as ProcessSnapshot[])
        : []
      const submittedProcesses = processes as ProcessSnapshot[]

      for (const [index, process] of submittedProcesses.entries()) {
        const nextProcessName = submittedProcesses[index + 1]?.process?.trim() ?? ''
        const wasCompleted = Boolean(previousProcesses[index]?.next_confirmed_at)
        const isNowCompleted = Boolean(process.next_confirmed_at)
        const isImmediatelyBeforeQc = /QC/i.test(nextProcessName)

        if (!wasCompleted && isNowCompleted && isImmediatelyBeforeQc) {
          const completedProcessName = process.process?.trim() || `Process ${index + 1}`

          await createNotification(db, {
            type: 'info',
            category: 'qc',
            title: `งานพร้อมตรวจ QC — ${id}`,
            description: `ใบงาน ${id}${dwgName} จบ Process ${completedProcessName} แล้ว และพร้อมเข้าสู่ ${nextProcessName}`,
            link: `/dashboard/process-details/${id}`,
          }).catch(() => {})
        }
      }
    }

    return NextResponse.json({ message: 'บันทึกสำเร็จ' })
  } catch (e) {
    console.error('PUT /api/projects/[id]:', e)
    return NextResponse.json({ message: 'เกิดข้อผิดพลาด' }, { status: 500 })
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const token = getToken(req)
    if (!token) return NextResponse.json({ message: 'Unauthorized' }, { status: 401 })
    jwt.verify(token, JWT_SECRET)

    const { id } = await params
    const client = await getClientPromise()
    const db = client.db('sistomat')

    const cleanId = id.trim()
    const variants = Array.from(new Set([
      cleanId,
      cleanId.startsWith('J') ? cleanId : `J${cleanId}`,
      cleanId.replace(/^J(?=[A-Z]-)/, ''),
    ])).filter(Boolean)

    const letterNumberMatch = cleanId.replace(/^J(?=[A-Z]-)/, '').match(/^([A-Z]+)-(\d+)$/)
    if (letterNumberMatch) {
      const prefix = letterNumberMatch[1]
      const num = parseInt(letterNumberMatch[2], 10)
      if (!isNaN(num)) {
        const d3 = String(num).padStart(3, '0')
        const d4 = String(num).padStart(4, '0')
        variants.push(`${prefix}-${d3}`, `J${prefix}-${d3}`)
        variants.push(`${prefix}-${d4}`, `J${prefix}-${d4}`)
      }
    }

    const uniqueVariants = Array.from(new Set(variants)).filter(Boolean)
    const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const prefixPattern = new RegExp(`^(${uniqueVariants.map(escapeRegExp).join('|')})(-|$)`)

    const [projectDocs, jobDocs] = await Promise.all([
      db.collection('projects').find({
        $or: [
          { project_id: { $in: uniqueVariants } },
          { project_id: { $regex: prefixPattern } },
          { level1: { $in: uniqueVariants } },
          { level2: { $in: uniqueVariants } },
          { level3: { $in: uniqueVariants } },
        ],
      }).toArray(),
      db.collection('jobs').find({
        $or: [
          { job_code: { $in: uniqueVariants } },
          { job_code: { $regex: prefixPattern } },
          { level1: { $in: uniqueVariants } },
          { level2: { $in: uniqueVariants } },
          { level3: { $in: uniqueVariants } },
        ],
      }).toArray(),
    ])

    if (projectDocs.length === 0 && jobDocs.length === 0) {
      return NextResponse.json({ message: `ไม่พบใบงาน "${id}"` }, { status: 404 })
    }

    const deletedAt = new Date()
    const purgeAt = new Date(deletedAt.getTime() + TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000)
    const actor = (() => {
      try { return jwt.verify(token, JWT_SECRET) as { username?: string } } catch { return undefined }
    })()
    await db.collection('deleted_projects').insertOne({
      project_id: cleanId,
      projects: projectDocs,
      jobs: jobDocs,
      files: filesFromSnapshots([...projectDocs, ...jobDocs] as Record<string, unknown>[]),
      deleted_at: deletedAt,
      purge_at: purgeAt,
      deleted_by: actor?.username ?? '',
    })
    await Promise.all([
      db.collection('projects').deleteMany({ _id: { $in: projectDocs.map((doc) => doc._id) } }),
      db.collection('jobs').deleteMany({ _id: { $in: jobDocs.map((doc) => doc._id) } }),
    ])

    // notify realtime page clients immediately
    emitRealtimeUpdate()

    return NextResponse.json({ message: 'ลบสำเร็จ' })
  } catch (e) {
    console.error('DELETE /api/projects/[id]:', e)
    return NextResponse.json({ message: 'เกิดข้อผิดพลาด' }, { status: 500 })
  }
}
