import { NextRequest, NextResponse } from 'next/server'
import { getClientPromise } from '@/lib/mongodb'
import { getEffectiveElapsedSeconds } from '@/lib/process-time'
import { isClosedJobStatus, summarizeProjectProgress, type ProgressJob } from '@/lib/project-progress'
import { isRowCompleted } from '@/lib/workers'
import jwt from 'jsonwebtoken'
import { purgeExpiredTrash } from '@/lib/trash'
import { isWorkOrderCode } from '@/lib/job-hierarchy'

const JWT_SECRET = process.env.JWT_SECRET!

function getTokenFromRequest(request: NextRequest): string | null {
  const authHeader = request.headers.get('Authorization')
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7)
  }
  return request.cookies.get('auth_token')?.value ?? null
}

// แปลง target_time ของกระบวนการ (รองรับรูปแบบดิบเช่น "130" = 1:30 เหมือนหน้าใบงาน) → วินาที
function parseTargetSeconds(raw: string | undefined): number {
  const value = (raw ?? '').trim()
  if (!value) return 0
  let hoursText = ''
  let minutesText = ''
  if (value.includes(':')) {
    const [h = '', m = ''] = value.split(':')
    hoursText = h.replace(/\D/g, '')
    minutesText = m.replace(/\D/g, '')
  } else {
    const digits = value.replace(/\D/g, '')
    if (digits.length <= 2) hoursText = digits
    else { hoursText = digits.slice(0, -2); minutesText = digits.slice(-2) }
  }
  const hours = Math.min(99, Number(hoursText) || 0)
  const minutes = Math.min(59, Number(minutesText) || 0)
  return hours * 3600 + minutes * 60
}

function secondsToHMS(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds))
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = safe % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export async function GET(request: NextRequest) {
  try {
    const token = getTokenFromRequest(request)
    if (!token) {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 })
    }

    // Authentication failures are expected client errors, not server errors.
    // Keep them outside the data-loading catch path so an expired JWT returns
    // the same 401 response as a missing or otherwise invalid token.
    try {
      jwt.verify(token, JWT_SECRET)
    } catch {
      return NextResponse.json({ message: 'Unauthorized' }, { status: 401 })
    }

    const client = await getClientPromise()
    const db = client.db('sistomat')
    await purgeExpiredTrash(db)

    const { searchParams } = new URL(request.url)
    const process  = searchParams.get('process')
    const statusFilter = searchParams.get('status') ?? 'all'
    const search   = searchParams.get('search')
    const dateFrom = searchParams.get('dateFrom')
    const dateTo   = searchParams.get('dateTo')
    const pageNum  = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10))
    const limit    = Math.min(10000, parseInt(searchParams.get('limit') ?? '50', 10))

    // ── Mode: filter by process name → paginated response for all-plans detail ──
    if (process) {
      const overtimeSettingDoc = await db.collection('settings').findOne({ key: 'overtime_threshold' })
      const defaultGraceMinutes = Number(overtimeSettingDoc?.grace_minutes ?? 0)
      const shouldFilterStatus = ['on-track', 'at-risk', 'completed'].includes(statusFilter)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const filter: Record<string, any> = {
        'processes.process': {
          $regex: `^${process.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
          $options: 'i',
        },
      }
      if (search) {
        filter.$or = [
          { project_id: { $regex: search, $options: 'i' } },
          { dwg_name:   { $regex: search, $options: 'i' } },
        ]
      }
      if (dateFrom || dateTo) {
        // due_date เก็บเป็น BSON Date ในข้อมูลส่วนใหญ่ แต่ข้อมูลเก่าบางส่วนเป็น string —
        // เทียบ string ตรงๆ กับฟิลด์ที่เป็น Date จะไม่ match เลยเพราะคนละ BSON type กัน
        // เลยต้องแปลงเป็น Date ก่อนเทียบเสมอด้วย $convert (onError/onNull กันพังถ้าไม่มีค่า)
        const dueDateAsDate = { $convert: { input: '$due_date', to: 'date', onError: null, onNull: null } }
        const conds: Record<string, unknown>[] = [{ $ne: [dueDateAsDate, null] }]
        if (dateFrom) conds.push({ $gte: [dueDateAsDate, new Date(`${dateFrom}T00:00:00.000Z`)] })
        if (dateTo)   conds.push({ $lte: [dueDateAsDate, new Date(`${dateTo}T23:59:59.999Z`)] })
        filter.$expr = { $and: conds }
      }
      const skip = (pageNum - 1) * limit
      // ดึงเอกสารทั้งหมดก่อน แล้วแตกเป็น 1 รายการต่อ 1 Process row
      // เพราะใบงานเดียวอาจมี Process ชื่อเดียวกันหลายแถว
      const docs = (await db.collection('projects').find(filter)
        .sort({ due_date: 1, project_id: 1 })
        .toArray()).filter((p) => !isClosedJobStatus(String(p.status ?? '')))
      const jobs = docs.flatMap((p) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const matchingProcesses = (p.processes ?? []).filter((pr: any) =>
          (pr.process ?? '').trim().toLowerCase() === process.trim().toLowerCase()
        )

        return matchingProcesses.map((proc: any, processIndex: number) => {
        const targetSecs = parseTargetSeconds(proc?.target_time)
        const elapsedSecs = proc ? getEffectiveElapsedSeconds(proc) : 0
        let overtimeSeconds = 0
        if (proc && targetSecs > 0) {
          const graceMinutes = String(proc.overtime_grace ?? '').trim()
            ? Number(proc.overtime_grace) || 0
            : defaultGraceMinutes
          overtimeSeconds = Math.max(0, elapsedSecs - (targetSecs + graceMinutes * 60))
        }

        const completed = proc ? isRowCompleted({
          workers: proc.workers ?? [],
          next_confirmed_at: proc.next_confirmed_at,
        }) : false
        const inProgress = !completed && Boolean(proc?.workers?.some((worker: { worker_id?: string; start_time?: string; stop_time?: string }) =>
          worker.worker_id && worker.start_time && !worker.stop_time
        ))

        return {
          _id: `${p._id.toString()}-${processIndex}`,
          job_code:     p.project_id ?? '',
          drawing_name: p.dwg_name   ?? '',
          quantity:     p.quantity   ?? 1,
          status:       p.status     ?? '',
          due_date:     typeof p.due_date === 'string' ? p.due_date : (p.due_date ? new Date(p.due_date).toISOString() : ''),
          target_time:  proc?.target_time ? secondsToHMS(targetSecs) : '',
          elapsed_time: proc ? secondsToHMS(elapsedSecs) : '',
          overtime_seconds: overtimeSeconds,
          is_overtime: overtimeSeconds > 0,
          completed,
          in_progress: inProgress,
        }
        })
      })
      const filteredJobs = shouldFilterStatus
        ? jobs.filter((job) => statusFilter === 'completed'
          ? job.completed
          : statusFilter === 'at-risk'
            ? !job.completed && job.is_overtime
            : !job.completed && !job.is_overtime)
        : jobs
      const pagedJobs = filteredJobs.slice(skip, skip + limit)
      return NextResponse.json({
        jobs: pagedJobs,
        total: filteredJobs.length,
        page: pageNum,
        limit,
      })
    }

    // ── Default mode: return plain array (backward compatible for process-qrcode) ──
    const projects = await db
      .collection('projects')
      .find({ type: { $ne: 'job' } })
      .sort({ received_date: -1 })
      .toArray()

    // รวมความคืบหน้าจากใบงานลูก (type: 'job') ด้วย query เดียว — level1 ของลูกอาจมี/ไม่มี prefix "J" ต่างจาก project_id
    const idByLevel1 = new Map<string, string>()
    for (const p of projects) {
      const id = String(p.project_id ?? '')
      if (!id) continue
      idByLevel1.set(id, id)
      idByLevel1.set(`J${id}`, id)
    }
    const children = idByLevel1.size === 0 ? [] : await db.collection('projects').find(
      { type: 'job', level1: { $in: Array.from(idByLevel1.keys()) } },
      { projection: { project_id: 1, dwg_name: 1, job_note: 1, level1: 1, status: 1, processes: 1, is_printed: 1, quantity: 1 } }
    ).toArray()
    const workOrderChildren = children.filter((child) => isWorkOrderCode(String(child.project_id ?? '')))
    // Legacy data may contain an intermediate child-group document such as
    // E-0743-003 without type: "job". When its real job children already
    // exist as JE-0743-003-01, keep the document untouched but do not render
    // it as another top-level project under Process QR Code.
    const topLevelProjectIds = new Set(projects.map((project) => String(project.project_id ?? '')))
    const childProjectIds = new Set(workOrderChildren.map((child) => String(child.project_id ?? '').toUpperCase()))
    const childGroupPattern = /^([A-Z]+-\d{3,4})-(\d{3})$/i
    const visibleProjects = projects.filter((project) => {
      const projectId = String(project.project_id ?? '')
      const match = projectId.match(childGroupPattern)
      if (!match) return true

      // Legacy imports may store the main project without the leading J
      // (C-0163) while child/group codes use it (JC-0163-007). Treat those
      // as the same hierarchy so the level2 group is not rendered as a
      // second top-level project.
      const base = match[1]
      const parentAliases = [base, base.startsWith('J') ? base.slice(1) : `J${base}`]
      if (!parentAliases.some((alias) => topLevelProjectIds.has(alias))) return true

      const childPrefixes = [
        `${base}-${match[2]}-`,
        `${base.startsWith('J') ? base.slice(1) : `J${base}`}-${match[2]}-`,
      ]
      return !Array.from(childProjectIds).some((childId) => childPrefixes.some((prefix) => childId.startsWith(prefix)))
    })
    const jobsByProject = new Map<string, ProgressJob[]>()
    for (const child of workOrderChildren) {
      const id = idByLevel1.get(String(child.level1))
      if (!id) continue
      const list = jobsByProject.get(id)
      if (list) list.push(child as ProgressJob)
      else jobsByProject.set(id, [child as ProgressJob])
    }

    const serialized = visibleProjects.map((p) => ({
      ...p,
      _id: p._id.toString(),
      progress: summarizeProjectProgress(jobsByProject.get(String(p.project_id)) ?? [p as ProgressJob]),
    }))

    return NextResponse.json(serialized)
  } catch (error) {
    console.error('GET /api/projects error:', error)
    return NextResponse.json(
      { message: 'เกิดข้อผิดพลาดในการดึงข้อมูล' },
      { status: 500 }
    )
  }
}
