'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { FileSpreadsheet, Loader2, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ThaiDateInput } from '@/components/ui/thai-date-input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useProcessOptions } from '@/lib/useProcessOptions'
import { useCurrentUser } from '@/lib/useCurrentUser'
import { useWorkersList } from '@/lib/useWorkersList'
import { normalizeTargetTime } from '@/components/pages/process-details/ProcessTable'
import {
  CANCELLED_JOB_STATUS,
  GENERAL_PROCESS_STATUSES,
  QC_PROCESS_STATUSES,
  isQcProcess,
} from '@/lib/process-status'

const STATUS_OPTIONS = [...new Set([...GENERAL_PROCESS_STATUSES, ...QC_PROCESS_STATUSES, CANCELLED_JOB_STATUS])]

function getToken() {
  if (typeof window === 'undefined') return ''
  return localStorage.getItem('token') ?? ''
}

interface ExportRow {
  job_code: string
  base_job_code: string
  job_note?: string
  dwg_name: string
  sender: string
  quantity: number
  received_date: string | null
  due_date: string | null
  status: string
  index: number
  process: string
  target_time: string
  skill: string
  elapsed_time: string
  damage_cost?: number | string | null
  remark?: string | null
  workers: string
  completed: boolean
  coating: string
}

interface TimeComparison {
  kind: 'overtime' | 'within' | 'none'
  label: string
  difference: string
}

function timeToSeconds(value: string, includeSeconds: boolean): number {
  const parts = value.split(':').map((part) => Number(part) || 0)
  return (parts[0] || 0) * 3600 + (parts[1] || 0) * 60 + (includeSeconds ? (parts[2] || 0) : 0)
}

function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds))
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const s = safe % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function formatDate(value: string | null): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

function templateDate(value: string | null): Date | '' {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date
}

function normalizeDamageCost(value: number | string | null | undefined): number {
  const amount = Number(value)
  return Number.isFinite(amount) && amount >= 0 ? amount : 0
}

function compareTime(targetTime: string, elapsedTime: string, completed: boolean): TimeComparison {
  const normalizedTarget = normalizeTargetTime(targetTime)
  const targetSeconds = timeToSeconds(normalizedTarget, false)
  if (targetSeconds <= 0) return { kind: 'none', label: 'ไม่กำหนดเป้าหมาย', difference: '—' }

  const elapsedSeconds = timeToSeconds(elapsedTime || '00:00:00', true)
  const difference = elapsedSeconds - targetSeconds
  if (difference > 0) {
    return { kind: 'overtime', label: 'เกินเป้าหมาย', difference: `+${formatDuration(difference)}` }
  }
  if (difference === 0) {
    return { kind: 'within', label: completed ? 'พอดีเป้าหมาย' : 'ถึงเวลาเป้าหมาย', difference: '00:00:00' }
  }
  return {
    kind: 'within',
    label: completed ? 'เสร็จก่อนเป้าหมาย' : 'ยังอยู่ในเป้าหมาย',
    difference: `-${formatDuration(Math.abs(difference))}`,
  }
}

export function ExportJobsPage() {
  const { role } = useCurrentUser()
  const canSeeSkill = role !== 'User'
  const { options: processOptions } = useProcessOptions()
  const { workers } = useWorkersList()
  const searchParams = useSearchParams()

  const [from, setFrom] = useState(() => searchParams.get('from') ?? '')
  const [to, setTo] = useState(() => searchParams.get('to') ?? '')
  const [dateField, setDateField] = useState<'received' | 'due' | 'worked'>(() => {
    const value = searchParams.get('dateField')
    return value === 'due' || value === 'worked' ? value : 'received'
  })
  const [job, setJob] = useState('')
  const [status, setStatus] = useState('all')
  const [process, setProcess] = useState('all')
  const [worker, setWorker] = useState('all')
  const [exportFormat, setExportFormat] = useState<'process' | 'job'>('process')

  const statusOptions = process !== 'all' && isQcProcess(process)
    ? [...QC_PROCESS_STATUSES, CANCELLED_JOB_STATUS]
    : process !== 'all'
      ? [...GENERAL_PROCESS_STATUSES, CANCELLED_JOB_STATUS]
      : STATUS_OPTIONS

  const [rows, setRows] = useState<ExportRow[]>([])
  const [loading, setLoading] = useState(false)
  const [searched, setSearched] = useState(false)
  const [error, setError] = useState('')

  const fetchRows = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (from) params.set('from', from)
      if (to) params.set('to', to)
      params.set('dateField', dateField)
      if (job.trim()) params.set('job', job.trim())
      if (status !== 'all') params.set('status', status)
      if (process !== 'all') params.set('process', process)
      if (worker !== 'all') params.set('worker', worker)

      const res = await fetch(`/api/jobs/export?${params.toString()}`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      })
      if (!res.ok) throw new Error('load failed')
      const data: ExportRow[] = await res.json()
      setRows(data)
      return data
    } catch {
      setError('โหลดข้อมูลไม่สำเร็จ กรุณาลองใหม่')
      return null
    } finally {
      setLoading(false)
      setSearched(true)
    }
  }, [from, to, dateField, job, status, process, worker])

  // เข้ามาจาก deep-link ที่มี from/to (เช่นจากหน้าสรุปรายเดือน) → ค้นหาให้เลยโดยไม่ต้องกดปุ่มเอง
  useEffect(() => {
    if (searchParams.get('from') || searchParams.get('to')) fetchRows()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ล็อกไม่ให้ <main> ด้านนอกเกิด scrollbar ซ้อน เพื่อให้หน้าจอพอดีและเลื่อนเฉพาะตารางด้านล่าง
  useEffect(() => {
    const mainEl = document.querySelector('main.flex-1') as HTMLElement | null
    if (!mainEl) return

    const originalOverflow = mainEl.style.overflow
    const originalPaddingBottom = mainEl.style.paddingBottom
    const originalPaddingTop = mainEl.style.paddingTop
    const originalHeight = mainEl.style.height

    mainEl.style.overflow = 'hidden'
    mainEl.style.paddingTop = '12px'
    mainEl.style.paddingBottom = '12px'
    mainEl.style.height = 'calc(100vh - 4rem)'

    return () => {
      mainEl.style.overflow = originalOverflow
      mainEl.style.paddingTop = originalPaddingTop
      mainEl.style.paddingBottom = originalPaddingBottom
      mainEl.style.height = originalHeight
    }
  }, [])

  const clearFilters = () => {
    setFrom('')
    setTo('')
    setDateField('received')
    setJob('')
    setStatus('all')
    setProcess('all')
    setWorker('all')
  }

  const elapsedToSeconds = (elapsed: string) => {
    const [h, m, s] = elapsed.split(':').map((v) => parseInt(v, 10) || 0)
    return h * 3600 + m * 60 + s
  }

  const totalMinutes = useMemo(
    () => Math.round(rows.reduce((sum, r) => sum + elapsedToSeconds(r.elapsed_time), 0) / 60),
    [rows],
  )

  const processSummary = useMemo(() => {
    const seconds = new Map<string, number>()
    for (const r of rows) {
      const key = r.process || '(ไม่ระบุ)'
      seconds.set(key, (seconds.get(key) ?? 0) + elapsedToSeconds(r.elapsed_time))
    }
    return Array.from(seconds.entries())
      .map(([processName, secs]) => ({ process: processName, minutes: Math.round(secs / 60) }))
      .sort((a, b) => b.minutes - a.minutes)
  }, [rows])

  const exportSummary = useMemo(() => {
    const uniqueJobs = new Map<string, number>()
    for (const row of rows) {
      if (!uniqueJobs.has(row.job_code)) uniqueJobs.set(row.job_code, row.quantity ?? 1)
    }
    return {
      jobCount: uniqueJobs.size,
      pieceCount: [...uniqueJobs.values()].reduce((sum, quantity) => sum + quantity, 0),
    }
  }, [rows])

  const handleExportProcessExcel = async (exportRows: ExportRow[] = rows) => {
    if (exportRows.length === 0) return
    const XLSX = await import('xlsx')
    const data = exportRows.map((r) => {
      const comparison = compareTime(r.target_time, r.elapsed_time, r.completed)
      const base: Record<string, string | number> = {
        'Job': r.job_code,
        'DWG': r.dwg_name,
        'Coating': r.coating,
        'จำนวนชิ้นงาน': r.quantity ?? 1,
        'วันรับงาน': formatDate(r.received_date),
        'วันกำหนดส่งมอบ': formatDate(r.due_date),
        'ลำดับ': r.index,
        'กระบวนการ': r.process,
        'เป้าหมาย (HH:MM)': normalizeTargetTime(r.target_time),
      }
      if (canSeeSkill) base['SKILL'] = r.skill
      base['รวมเวลา'] = r.elapsed_time
      const damageCost = normalizeDamageCost(r.damage_cost)
      base['ค่าความเสียหาย (บาท)'] = damageCost > 0 ? damageCost : ''
      base['หมายเหตุ'] = r.remark ?? ''
      base['ส่วนต่างเวลา'] = comparison.difference
      base['ผลเทียบเป้าหมาย'] = comparison.label
      base['พนักงาน'] = r.workers
      base['สถานะ'] = r.status
      return base
    })
    const uniqueJobs = new Map<string, number>()
    for (const row of exportRows) {
      if (!uniqueJobs.has(row.job_code)) uniqueJobs.set(row.job_code, row.quantity ?? 1)
    }
    const totalPieces = [...uniqueJobs.values()].reduce((sum, quantity) => sum + quantity, 0)
    const summaryRows: (string | number)[][] = [
      ['สรุปข้อมูล Export', 'จำนวน Job ย่อยทั้งหมด', uniqueJobs.size, 'จำนวนชิ้นงานทั้งหมด', totalPieces],
      [],
    ]
    const headers = Object.keys(data[0] ?? {})
    const detailRows = data.map((row) => headers.map((header) => row[header] ?? ''))
    const ws = XLSX.utils.aoa_to_sheet([
      ...summaryRows,
      headers,
      ...detailRows,
    ])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'ตารางงาน')
    const stamp = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(wb, `ตารางงาน-${stamp}.xlsx`)
  }

  const handleExportJobExcel = async (exportRows: ExportRow[] = rows) => {
    if (exportRows.length === 0) return
    const XLSX = await import('xlsx')
    const grouped = new Map<string, ExportRow[]>()
    for (const row of exportRows) {
      const list = grouped.get(row.job_code) ?? []
      list.push(row)
      grouped.set(row.job_code, list)
    }

    const response = await fetch('/work-schedule-2026-template.xlsx')
    if (!response.ok) throw new Error('ไม่พบไฟล์ Template ตารางงาน')
    const workbook = XLSX.read(await response.arrayBuffer(), { type: 'array', cellDates: true })
    const sheet = workbook.Sheets['ต.ค.69'] ?? workbook.Sheets[workbook.SheetNames[0]]
    if (!sheet) throw new Error('ไม่พบชีตสำหรับ Export งานเป็น Job')

    // Remove the two legacy Process columns (H:I) from the generated Job export.
    const sourceRange = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1:L1')
    const removeStart = 7
    const removeCount = 2
    for (let row = sourceRange.s.r; row <= sourceRange.e.r; row += 1) {
      for (let col = removeStart; col <= sourceRange.e.c - removeCount; col += 1) {
        const sourceAddress = XLSX.utils.encode_cell({ r: row, c: col + removeCount })
        const targetAddress = XLSX.utils.encode_cell({ r: row, c: col })
        if (sheet[sourceAddress]) sheet[targetAddress] = sheet[sourceAddress]
        else delete sheet[targetAddress]
      }
      for (let col = sourceRange.e.c - removeCount + 1; col <= sourceRange.e.c; col += 1) {
        delete sheet[XLSX.utils.encode_cell({ r: row, c: col })]
      }
    }
    sheet['!merges'] = (sheet['!merges'] ?? [])
      .filter((merge: { s: { c: number }; e: { c: number } }) => merge.e.c < removeStart || merge.s.c >= removeStart + removeCount)
      .map((merge: { s: { c: number; r: number }; e: { c: number; r: number } }) => ({
        s: { ...merge.s, c: merge.s.c >= removeStart + removeCount ? merge.s.c - removeCount : merge.s.c },
        e: { ...merge.e, c: merge.e.c >= removeStart + removeCount ? merge.e.c - removeCount : merge.e.c },
      }))
    if (sheet['!cols']) sheet['!cols'].splice(removeStart, removeCount)
    sourceRange.e.c -= removeCount
    sheet['!ref'] = XLSX.utils.encode_range(sourceRange)

    const setCell = (address: string, value: string | number | Date) => {
      const previous = sheet[address] ?? {}
      const type = value instanceof Date ? 'd' : typeof value === 'number' ? 'n' : 's'
      sheet[address] = { ...previous, t: type, v: value }
    }

    setCell('H2', '')
    setCell('H3', 'Coating')

    let rowNumber = 4
    let sequence = 1
    for (const jobRows of grouped.values()) {
      const first = jobRows[0]
      const remarks = [...new Set(
        jobRows
          .map((row) => row.remark?.trim())
          .filter((remark): remark is string => Boolean(remark)),
      )].join(' / ')
      const coatings = [...new Set(
        jobRows
          .map((row) => row.coating?.trim())
          .filter((coating): coating is string => Boolean(coating)),
      )].join(' / ')
      const damageByProcess = jobRows
        .map((row) => ({
          process: row.process?.trim() || 'ไม่ระบุ process',
          amount: normalizeDamageCost(row.damage_cost),
        }))
        .filter((row) => row.amount > 0)
        .map((row) => (
          `${row.process}: ${row.amount.toLocaleString('th-TH', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })} บาท`
        ))
      const totalDamage = jobRows.reduce((sum, row) => sum + normalizeDamageCost(row.damage_cost), 0)
      setCell(`A${rowNumber}`, sequence++)
      setCell(`B${rowNumber}`, templateDate(first.received_date))
      setCell(`C${rowNumber}`, templateDate(first.due_date))
      setCell(`D${rowNumber}`, first.job_code)
      setCell(`E${rowNumber}`, first.dwg_name || '')
      setCell(`F${rowNumber}`, first.quantity ?? 1)
      setCell(`G${rowNumber}`, first.sender || '')
      setCell(`H${rowNumber}`, coatings)
      setCell(`I${rowNumber}`, remarks)
      setCell(`J${rowNumber}`, totalDamage > 0
        ? `${damageByProcess.length > 0 ? `${damageByProcess.join('\n')}\n` : ''}รวม: ${totalDamage.toLocaleString('th-TH', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })} บาท`
        : '')
      rowNumber += 1
    }

    const lastDataRow = Math.max(3, rowNumber - 1)
    const damageHeader = sheet['I2'] ?? {}
    sheet['J2'] = { ...damageHeader, t: 's', v: 'ค่าความเสียหาย (บาท)' }
    sheet['!merges'] = [
      ...(sheet['!merges'] ?? []),
      { s: { c: 9, r: 1 }, e: { c: 9, r: 2 } },
    ]
    sheet['!ref'] = `A1:J${lastDataRow}`
    sheet['!autofilter'] = { ref: `A3:J${lastDataRow}` }
    sheet['!margins'] = { left: 0.2, right: 0.2, top: 0.35, bottom: 0.35, header: 0.1, footer: 0.1 }

    const minWidths = [7, 12, 12, 20, 24, 10, 18, 18, 20, 24]
    const maxWidths = [9, 14, 14, 30, 38, 12, 24, 26, 34, 34]
    const widths = minWidths.map((minimum, columnIndex) => {
      let longest = 0
      for (let rowIndex = 0; rowIndex < lastDataRow; rowIndex += 1) {
        const cell = sheet[XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex })]
        const value = cell?.v instanceof Date ? '00/00/0000' : String(cell?.v ?? '')
        longest = Math.max(longest, value.length)
      }
      const previous = sheet['!cols']?.[columnIndex] ?? {}
      return { ...previous, width: Math.min(maxWidths[columnIndex], Math.max(minimum, longest + 2)) }
    })
    sheet['!cols'] = widths

    const outputSheetName = 'สเปชใหม่'
    workbook.SheetNames = [outputSheetName]
    workbook.Sheets = { [outputSheetName]: sheet }

    const stamp = new Date().toISOString().slice(0, 10)
    XLSX.writeFile(workbook, `ตารางงานแบบจ๊อบ-${stamp}.xlsx`, { cellDates: true })
  }

  const handleExportExcel = async () => {
    const latestRows = await fetchRows()
    if (!latestRows?.length) return
    if (exportFormat === 'job') await handleExportJobExcel(latestRows)
    else await handleExportProcessExcel(latestRows)
  }

  return (
    <div className="flex flex-col h-full w-full font-sans gap-2.5 overflow-hidden">
      {/* Header */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">Export ตารางงาน</h1>
          <p className="text-xs sm:text-sm text-gray-500 mt-0.5">เลือกตัวกรองแล้วดูตาราง หรือส่งออกเป็น Excel</p>
        </div>
        <div className="flex items-center gap-2">
          <Select value={exportFormat} onValueChange={(value) => setExportFormat(value as 'process' | 'job')}>
            <SelectTrigger className="h-9 w-[190px] rounded-full text-xs">
              <SelectValue placeholder="รูปแบบการ Export" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="process">การออกขั้นตอนการทำงาน</SelectItem>
              <SelectItem value="job">การนำออกเป็นจ๊อบ</SelectItem>
            </SelectContent>
          </Select>
          <Button
            onClick={handleExportExcel}
            disabled={loading}
            className="gap-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold h-9 px-4"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Export Excel
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="shrink-0 rounded-xl border border-gray-200 bg-white shadow-sm p-3 sm:p-4">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-8">
          <div>
            <label htmlFor="export-job-search" className="text-xs font-semibold text-gray-600 mb-1 block">เลข Job</label>
            <Input
              id="export-job-search"
              value={job}
              onChange={(e) => setJob(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') fetchRows() }}
              placeholder="ค้นหาเลข Job"
              className="h-9 text-xs"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-600 mb-1 block">กรองตามวันที่</label>
            <Select value={dateField} onValueChange={(value) => setDateField(value as 'received' | 'due' | 'worked')}>
              <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="received">วันที่รับงาน</SelectItem>
                <SelectItem value="due">วันที่ส่งงาน</SelectItem>
                <SelectItem value="worked">วันที่ทำงาน</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-600 mb-1 block">วันที่ (จาก)</label>
            <ThaiDateInput value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 text-xs" />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-600 mb-1 block">ถึง</label>
            <ThaiDateInput value={to} onChange={(e) => setTo(e.target.value)} className="h-9 text-xs" />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-600 mb-1 block">สถานะ</label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">ทุกสถานะ</SelectItem>
                {statusOptions.map((s) => (
                  <SelectItem key={s} value={s}>{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-600 mb-1 block">กระบวนการ</label>
            <Select value={process} onValueChange={setProcess}>
              <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">ทุกกระบวนการ</SelectItem>
                {processOptions.map((p) => (
                  <SelectItem key={p} value={p}>{p}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-600 mb-1 block">พนักงาน</label>
            <Select value={worker} onValueChange={setWorker}>
              <SelectTrigger className="h-9 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">ทุกคน</SelectItem>
                {workers.map((w) => (
                  <SelectItem key={w.code} value={String(w.code)}>{w.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end gap-2">
            <Button
              onClick={fetchRows}
              disabled={loading}
              className="gap-1.5 rounded-full bg-gray-900 hover:bg-gray-800 text-white text-xs font-semibold h-9 px-4 flex-1"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              ค้นหา
            </Button>
            <Button
              onClick={clearFilters}
              variant="outline"
              className="gap-1.5 rounded-full border-gray-200 text-gray-600 text-xs font-semibold h-9 px-3"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="flex-1 min-h-0 flex flex-col rounded-xl border border-gray-200 bg-white shadow-sm overflow-hidden">
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 sm:px-5 py-2.5 bg-[#fde047]">
          <h2 className="text-sm sm:text-base font-bold text-gray-900 tracking-wide">ตารางงาน</h2>
          {searched && <span className="text-xs font-semibold text-gray-700">Job ย่อย {exportSummary.jobCount.toLocaleString()} รายการ · ชิ้นงาน {exportSummary.pieceCount.toLocaleString()} ชิ้น · {rows.length.toLocaleString()} แถว · รวมเวลา {totalMinutes.toLocaleString()} นาที</span>}
          {searched && (
            <span className="hidden text-xs font-semibold text-gray-700">
              {rows.length} แถว {rows.length > 0 && `· รวมเวลาทั้งหมด ${totalMinutes.toLocaleString()} นาที`}
            </span>
          )}
        </div>

        {error && <p className="shrink-0 px-5 py-4 text-sm text-red-600">{error}</p>}

        {!error && rows.length > 0 && (
          <div className="shrink-0 flex flex-wrap gap-2 px-4 sm:px-5 py-2 border-b border-gray-100 bg-gray-50/60 max-h-24 overflow-y-auto">
            {processSummary.map((s) => (
              <span
                key={s.process}
                className="inline-flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-0.5 text-xs"
              >
                <span className="font-semibold text-gray-700">{s.process}</span>
                <span className="text-gray-500">{s.minutes.toLocaleString()} นาที</span>
              </span>
            ))}
          </div>
        )}

        {!error && !searched && (
          <div className="flex-1 flex items-center justify-center p-8 text-center text-sm text-gray-400">
            เลือกตัวกรองแล้วกด &quot;ค้นหา&quot; เพื่อแสดงตาราง
          </div>
        )}

        {!error && searched && rows.length === 0 && (
          <div className="flex-1 flex items-center justify-center p-8 text-center text-sm text-gray-400">
            ไม่พบข้อมูลตามตัวกรองที่เลือก
          </div>
        )}

        {!error && rows.length > 0 && (
          <div className="flex-1 min-h-0 overflow-auto pb-4">
            <table className="w-full min-w-max border-separate border-spacing-0" style={{ fontSize: '12px' }}>
              <thead className="sticky top-0 z-20">
                <tr style={{ backgroundColor: '#a5f3fc' }}>
                  <th className="sticky left-0 top-0 z-30 bg-[#a5f3fc] border-t border-b border-r border-l border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 min-w-36 shadow-[2px_0_4px_-1px_rgba(0,0,0,0.12)]">Job</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 min-w-35">DWG</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 w-16">จำนวนชิ้นงาน</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 min-w-24">วันรับงาน</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 min-w-24">วันกำหนดส่งมอบ</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 w-10">ลำดับ</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 min-w-25">กระบวนการ</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 w-16 leading-snug">
                    เป้าหมาย<br /><span className="font-normal text-[10px]">(HH:MM)</span>
                  </th>
                  {canSeeSkill && (
                    <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 w-12">SKILL</th>
                  )}
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 w-20">รวมเวลา</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-red-700 px-2 py-1.5 min-w-28 leading-snug">
                    ค่าความเสียหาย<br /><span className="font-normal text-[10px]">(บาท)</span>
                  </th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 min-w-40">หมายเหตุ</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 min-w-32">ส่วนต่างเวลา</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 min-w-40">พนักงาน</th>
                  <th className="sticky top-0 z-20 bg-[#a5f3fc] border-t border-b border-r border-slate-300 text-center font-bold text-slate-800 px-2 py-1.5 w-24">สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const comparison = compareTime(r.target_time, r.elapsed_time, r.completed)
                  const rowBg = i % 2 === 0 ? 'bg-white' : 'bg-slate-50'
                  return (
                  <tr key={`${r.job_code}-${r.index}`} className={rowBg}>
                    <td className={`sticky left-0 z-10 border-b border-r border-l border-slate-300 px-2 py-1.5 font-semibold text-slate-700 shadow-[2px_0_4px_-1px_rgba(0,0,0,0.12)] ${rowBg}`}>{r.job_code}</td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-slate-600">{r.dwg_name || '—'}</td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-center font-medium text-slate-700">{r.quantity ?? 1}</td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-center text-slate-600">{formatDate(r.received_date)}</td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-center text-slate-600">{formatDate(r.due_date)}</td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-center text-slate-600">{r.index}</td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-slate-700">{r.process || '—'}</td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-center text-slate-600">{normalizeTargetTime(r.target_time)}</td>
                    {canSeeSkill && (
                      <td className="border-b border-r border-slate-300 px-2 py-1.5 text-center text-slate-600">{r.skill || '—'}</td>
                    )}
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-center text-slate-600">{r.elapsed_time || '00:00:00'}</td>
                    <td className="border-b border-r border-slate-300 bg-red-50/30 px-2 py-1.5 text-right font-medium text-slate-700">
                      {normalizeDamageCost(r.damage_cost).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-slate-600">{r.remark?.trim() || '—'}</td>
                    <td className={`border-b border-r border-slate-300 px-2 py-1.5 text-center font-semibold ${
                      comparison.kind === 'overtime'
                        ? 'bg-red-100 text-red-700'
                        : comparison.kind === 'within'
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-gray-100 text-gray-500'
                    }`}>
                      <div>{comparison.difference}</div>
                      <div className="text-[10px] font-medium">{comparison.label}</div>
                    </td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-slate-700">{r.workers || '—'}</td>
                    <td className="border-b border-r border-slate-300 px-2 py-1.5 text-center text-slate-600">{r.status || '—'}</td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
