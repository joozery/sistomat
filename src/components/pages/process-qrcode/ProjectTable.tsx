'use client'

import { useRouter } from 'next/navigation'
import { Fragment, useState } from 'react'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Loader2, ExternalLink, Search, Plus, Clock, Calendar, CheckCircle2, QrCode, FileSpreadsheet, Trash2, AlertTriangle, Printer, Pencil } from 'lucide-react'
import { useCurrentUser } from '@/lib/useCurrentUser'
import { isWorkOrderCode } from '@/lib/job-hierarchy'

interface Project {
  project_id: string
  received_date: string
  due_date: string
  progress?: {
    status: 'none' | 'not_started' | 'in_progress' | 'done'
    current_step: string
    extra_steps: number
    elapsed_seconds: number
    jobs_total: number
    jobs_done: number
    jobs_printed?: number
    jobs_pending_process?: number
    active_steps?: { process: string; count: number }[]
  }
}

interface MatchedJob {
  job_code: string
  level1?: string
  drawing_name?: string
  quantity?: number
  status?: string
  is_printed?: boolean
  received_date?: string
  due_date?: string
}

interface ProjectTableProps {
  projects: Project[]
  loading: boolean
  currentPage: number
  totalPages: number
  filteredCount: number
  itemsPerPage: number
  onPageChange: (page: number) => void
  search: string
  onSearchChange: (value: string) => void
  onOpenAddDialog: () => void
  onOpenImportDialog: () => void
  onDeleted: () => void
  matchedJobs: MatchedJob[]
}

function formatDate(dateString: string) {
  if (!dateString) return '-'
  try {
    return new Date(dateString).toLocaleDateString('th-TH', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    })
  } catch {
    return dateString
  }
}

function formatDuration(totalSeconds: number) {
  if (!totalSeconds || totalSeconds < 1) return '-'
  const minutes = Math.floor(totalSeconds / 60)
  if (minutes < 1) return '< 1 นาที'
  const hours = Math.floor(minutes / 60)
  return hours > 0 ? `${hours} ชม. ${minutes % 60} นาที` : `${minutes} นาที`
}

const statusBadge = {
  not_started: { label: 'ยังไม่เริ่ม', className: 'bg-gray-50 text-gray-600 border-gray-200', iconClass: 'text-gray-400' },
  in_progress: { label: 'กำลังดำเนินการ', className: 'bg-emerald-50 text-emerald-700 border-emerald-200', iconClass: 'text-emerald-600' },
  done: { label: 'เสร็จสิ้น', className: 'bg-blue-50 text-blue-700 border-blue-200', iconClass: 'text-blue-600' },
} as const

export function ProjectTable({
  projects,
  loading,
  currentPage,
  totalPages,
  filteredCount,
  itemsPerPage,
  onPageChange,
  search,
  onSearchChange,
  onOpenAddDialog,
  onOpenImportDialog,
  onDeleted,
  matchedJobs,
}: ProjectTableProps) {
  const router = useRouter()
  const { role } = useCurrentUser()
  // role "User" และ "ช่าง" ดูรายการนี้ได้อย่างเดียว — ลบ/ติ๊กเลือก/นำเข้า Excel/เพิ่มกระบวนการ ทำไม่ได้
  const isReadOnly = role === 'User' || role === 'ช่าง'
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [renameTarget, setRenameTarget] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renaming, setRenaming] = useState(false)
  const [renameError, setRenameError] = useState('')

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [bulkDeleteError, setBulkDeleteError] = useState('')

  const allOnPageSelected = projects.length > 0 && projects.every((p) => selected.has(p.project_id))

  function toggleSelectAll() {
    setSelected((prev) => {
      const next = new Set(prev)
      if (allOnPageSelected) {
        projects.forEach((p) => next.delete(p.project_id))
      } else {
        projects.forEach((p) => next.add(p.project_id))
      }
      return next
    })
  }

  function toggleSelectOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError('')
    try {
      const token = localStorage.getItem('token')
      const res = await fetch(`/api/projects/${encodeURIComponent(deleteTarget)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'ลบไม่สำเร็จ')
      setDeleteTarget(null)
      onDeleted()
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด')
    } finally {
      setDeleting(false)
    }
  }

  async function handleConfirmRename() {
    if (!renameTarget) return
    setRenaming(true)
    setRenameError('')
    try {
      const token = localStorage.getItem('token')
      const res = await fetch(`/api/projects/${encodeURIComponent(renameTarget)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ rename_project: { new_project_id: renameValue } }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.message || 'เปลี่ยนรหัสไม่สำเร็จ')
      setRenameTarget(null)
      setRenameValue('')
      onDeleted()
    } catch (err) {
      setRenameError(err instanceof Error ? err.message : 'เปลี่ยนรหัสไม่สำเร็จ')
    } finally {
      setRenaming(false)
    }
  }

  async function handleConfirmBulkDelete() {
    setBulkDeleting(true)
    setBulkDeleteError('')
    const token = localStorage.getItem('token')
    const ids = Array.from(selected)
    const failed: string[] = []
    try {
      for (const id of ids) {
        try {
          const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          })
          if (!res.ok) failed.push(id)
        } catch {
          failed.push(id)
        }
      }
      if (failed.length > 0) {
        setBulkDeleteError(`ลบไม่สำเร็จ ${failed.length} รายการ: ${failed.join(', ')}`)
        setSelected(new Set(failed))
      } else {
        setBulkDeleteOpen(false)
        setSelected(new Set())
      }
      onDeleted()
    } finally {
      setBulkDeleting(false)
    }
  }

  const openProject = (projectId: string) => {
    // job-list/[parentId] itself retries with a "J" prefix if this
    // level1 has no jobs, so just link verbatim — no need to guess here
    const looksLikeLevel1 = /^J?[A-Z]-\d{3,4}$/.test(projectId)
    router.push(looksLikeLevel1 ? `/dashboard/job-list/${projectId}` : `/dashboard/process-details/${projectId}`)
  }

  const matchedJobsFor = (projectId: string) =>
    search
      ? matchedJobs.filter((j) => j.level1 === projectId || j.level1 === `J${projectId}`)
      : []

  const renderPrintBadge = (progress: Project['progress']) => {
    const total = progress?.jobs_total ?? 0
    const printed = progress?.jobs_printed ?? 0
    if (total === 0) return <span className="text-gray-300 text-xs">—</span>

    if (printed === 0) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-gray-100 text-gray-500">
          <Printer className="h-3 w-3 text-gray-400" /> 0/{total}
        </span>
      )
    }

    if (printed < total) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
          <Printer className="h-3 w-3 text-amber-600" /> {printed}/{total}
        </span>
      )
    }

    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
        <Printer className="h-3 w-3 text-emerald-600" /> {printed}/{total} (ครบ)
      </span>
    )
  }

  const renderStepBadge = (progress: Project['progress']) => {
    const steps = progress?.active_steps?.length
      ? progress.active_steps
      : progress?.current_step ? [{ process: progress.current_step, count: 1 }] : []
    if (steps.length === 0) return <span className="text-xs text-gray-400">-</span>
    return (
      <div className="flex flex-wrap gap-1 max-w-[260px]">
        {steps.map((step, index) => (
          <Badge key={step.process} variant="outline"
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold max-w-full ${index === 0
              ? 'bg-[#7B1A1A] text-white border-[#7B1A1A]'
              : 'bg-red-50 text-[#7B1A1A] border-red-100'}`}>
            <span className="truncate">{step.process}</span>
            {step.count > 1 && <span className="ml-1 shrink-0">×{step.count}</span>}
          </Badge>
        ))}
      </div>
    )
  }

  const renderStatusBadge = (progress: Project['progress']) => {
    const badge = progress && progress.status !== 'none' ? statusBadge[progress.status] : null
    if (!badge || !progress) return <span className="text-xs text-gray-400">-</span>
    return (
      <Badge variant="outline" className={`rounded-full gap-1 ${badge.className}`}>
        <CheckCircle2 className={`h-3 w-3 ${badge.iconClass}`} />
        {badge.label}
        {progress.jobs_total > 1 && (
          <span className="opacity-75">{progress.jobs_done}/{progress.jobs_total}</span>
        )}
      </Badge>
    )
  }

  const renderMatchedJobs = (jobs: MatchedJob[], className: string) => (
    <div className={className}>
      <p className="text-[10px] font-bold text-amber-700 uppercase tracking-wider mb-1.5">
        Job ที่ตรงกับคำค้นหา ({jobs.length})
      </p>
      <div className="space-y-1">
        {jobs.map((job) => (
          <div
            key={job.job_code}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs bg-white rounded-lg border border-amber-100 px-3 py-1.5"
          >
            <span className="font-mono font-semibold text-gray-800">{job.job_code}</span>
            {job.drawing_name && (
              <span className="text-gray-500 truncate flex-1 min-w-[6rem]">{job.drawing_name}</span>
            )}
            {job.quantity != null && (
              <span className="text-gray-400 shrink-0">{job.quantity} ชิ้น</span>
            )}
            <span className="inline-flex items-center gap-1 text-[10px] text-gray-500 bg-gray-50 border border-gray-100 px-1.5 py-0.5 rounded-full shrink-0">
              <Calendar className="h-2.5 w-2.5 text-gray-400" />
              รับงาน {formatDate(job.received_date ?? '')}
            </span>
            <span className="inline-flex items-center gap-1 text-[10px] text-gray-500 bg-gray-50 border border-gray-100 px-1.5 py-0.5 rounded-full shrink-0">
              <Calendar className="h-2.5 w-2.5 text-gray-400" />
              ส่งมอบ {formatDate(job.due_date ?? '')}
            </span>
            {job.is_printed ? (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-full shrink-0">
                <Printer className="h-2.5 w-2.5 text-emerald-600" /> ปริ้นแล้ว
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-full shrink-0">
                <Printer className="h-2.5 w-2.5 text-amber-600" /> ยังไม่ปริ้น
              </span>
            )}
            {job.status && (
              <Badge variant="outline" className="rounded-full text-[10px] px-2 py-0 shrink-0">
                {job.status}
              </Badge>
            )}
            {isWorkOrderCode(job.job_code) && <Button
              size="sm"
              variant="ghost"
              className="h-6 rounded-full text-[#7B1A1A] hover:bg-red-50 text-[11px] font-semibold gap-1 px-2 shrink-0 ml-auto"
              onClick={() => router.push(`/dashboard/process-details/${encodeURIComponent(job.job_code)}`)}
            >
              ใบงาน <ExternalLink className="h-3 w-3" />
            </Button>}
          </div>
        ))}
      </div>
    </div>
  )

  return (
    <div className="rounded-xl border border-gray-200/70 bg-white overflow-hidden font-sans">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-gray-100 px-4 py-3 sm:px-6 sm:py-4 bg-gray-50/40">
        <div className="relative w-full sm:w-80">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input
            placeholder="ค้นหาเลขที่โปรเจค..."
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            className="pl-10 h-10 rounded-full border-gray-200 bg-white text-sm focus:border-[#7B1A1A] transition-all"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          {!isReadOnly && selected.size > 0 && (
            <Button
              onClick={() => { setBulkDeleteError(''); setBulkDeleteOpen(true) }}
              variant="outline"
              className="gap-2 rounded-full h-10 border-red-200 text-red-600 hover:bg-red-50 hover:text-red-700 px-4 text-sm"
            >
              <Trash2 className="h-4 w-4" />
              <span>ลบที่เลือก ({selected.size})</span>
            </Button>
          )}
          {!isReadOnly && (
            <Button
              onClick={onOpenAddDialog}
              className="gap-2 rounded-full h-10 bg-[#7B1A1A] hover:bg-[#5C1212] text-white px-5 shadow-sm transition-all"
            >
              <Plus className="h-4 w-4" />
              <span>เพิ่มJOB</span>
            </Button>
          )}
        </div>
      </div>

      {/* Table */}
      {loading ? (
        <div className="flex justify-center items-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-[#7B1A1A]" />
        </div>
      ) : (
        <>
          {/* มือถือ: แสดงเป็นการ์ดแทนตาราง */}
          <div className="md:hidden divide-y divide-gray-100">
            {projects.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 h-32 text-gray-400">
                <QrCode className="h-6 w-6 opacity-30" />
                <p className="text-sm">ไม่พบโปรเจคที่ค้นหา</p>
              </div>
            ) : (
              projects.map((project, index) => {
                const jobsForProject = matchedJobsFor(project.project_id)
                return (
                  <div key={project.project_id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        {!isReadOnly && (
                          <input
                            type="checkbox"
                            checked={selected.has(project.project_id)}
                            onChange={() => toggleSelectOne(project.project_id)}
                            className="h-4 w-4 shrink-0 rounded border-gray-300 accent-[#7B1A1A] cursor-pointer"
                          />
                        )}
                        <span className="text-xs font-bold text-gray-400 shrink-0">
                          {String((currentPage - 1) * itemsPerPage + index + 1).padStart(2, '0')}
                        </span>
                        <span className="font-mono font-bold text-sm text-gray-800 truncate">{project.project_id}</span>
                        {!isReadOnly && (
                          <button
                            type="button"
                            title="แก้ไขรหัส Job ใหญ่"
                            onClick={() => { setRenameTarget(project.project_id); setRenameValue(project.project_id); setRenameError('') }}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-gray-400 hover:bg-red-50 hover:text-[#7B1A1A]"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                        )}
                        {role?.trim().toLowerCase() === 'superadmin' && (project.progress?.jobs_pending_process ?? 0) > 0 && (
                          <span
                            title={`มี ${project.progress!.jobs_pending_process} จ๊อบย่อยที่รอเพิ่ม Process`}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-300 whitespace-nowrap"
                          >
                            <AlertTriangle className="h-2.5 w-2.5 text-amber-600" />
                            รอเพิ่ม Process ({project.progress!.jobs_pending_process})
                          </span>
                        )}
                      </div>
                      <div className="shrink-0">{renderStatusBadge(project.progress)}</div>
                    </div>

                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[11px] text-gray-400 shrink-0">ขั้นตอน</span>
                        {renderStepBadge(project.progress)}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[11px] text-gray-400">ปริ้นใบงาน:</span>
                        {renderPrintBadge(project.progress)}
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <p className="text-[10px] text-gray-400 mb-0.5">วันที่รับงาน</p>
                        <p className="font-medium text-gray-700">{formatDate(project.received_date)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-gray-400 mb-0.5">กำหนดส่งมอบ</p>
                        <p className="font-medium text-gray-700">{formatDate(project.due_date)}</p>
                      </div>
                      <div>
                        <p className="text-[10px] text-gray-400 mb-0.5">ระยะเวลาใช้งาน</p>
                        <p className="font-medium text-gray-700">{formatDuration(project.progress?.elapsed_seconds ?? 0)}</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="flex-1 h-9 rounded-full border-[#7B1A1A]/30 text-[#7B1A1A] hover:bg-red-50 hover:text-[#5C1212] text-xs font-semibold gap-1"
                        onClick={() => openProject(project.project_id)}
                      >
                        <span>ดูรายละเอียด</span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </Button>
                      {!isReadOnly && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-9 w-9 p-0 rounded-full text-gray-400 hover:bg-red-50 hover:text-red-600"
                          onClick={() => setDeleteTarget(project.project_id)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>

                    {jobsForProject.length > 0 &&
                      renderMatchedJobs(jobsForProject, 'bg-amber-50/40 border-l-2 border-amber-300 rounded-r-lg px-3 py-2.5')}
                  </div>
                )
              })
            )}
          </div>

          <div className="hidden md:block">
          <Table>
            <TableHeader className="bg-gray-50/80">
              <TableRow className="hover:bg-transparent border-gray-100">
                <TableHead className="w-10 text-center">
                  {!isReadOnly && (
                    <input
                      type="checkbox"
                      checked={allOnPageSelected}
                      onChange={toggleSelectAll}
                      className="h-3.5 w-3.5 rounded border-gray-300 accent-[#7B1A1A] cursor-pointer"
                    />
                  )}
                </TableHead>
                <TableHead className="w-12 text-center text-xs font-bold text-gray-400 uppercase">#</TableHead>
                <TableHead className="text-xs font-bold text-gray-500 uppercase">เลขที่โปรเจค</TableHead>
                <TableHead className="text-xs font-bold text-gray-500 uppercase">ขั้นตอนปัจจุบัน</TableHead>
                <TableHead className="text-xs font-bold text-gray-500 uppercase">วันที่รับงาน</TableHead>
                <TableHead className="text-xs font-bold text-gray-500 uppercase">ระยะเวลาใช้งาน</TableHead>
                <TableHead className="text-xs font-bold text-gray-500 uppercase">กำหนดส่งมอบ</TableHead>
                <TableHead className="text-xs font-bold text-gray-500 uppercase">สถานะ</TableHead>
                <TableHead className="text-xs font-bold text-gray-500 uppercase text-center">ปริ้นใบงาน</TableHead>
                <TableHead className="text-xs font-bold text-gray-500 uppercase text-center w-28">การจัดการ</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="divide-y divide-gray-100">
              {projects.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={10} className="h-32 text-center text-gray-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <QrCode className="h-6 w-6 opacity-30" />
                      <p className="text-sm">ไม่พบโปรเจคที่ค้นหา</p>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                projects.map((project, index) => {
                  const progress = project.progress
                  const jobsForProject = matchedJobsFor(project.project_id)

                  return (
                  <Fragment key={project.project_id}>
                    <TableRow className="hover:bg-red-50/20 transition-colors group">
                      <TableCell className="text-center">
                        {!isReadOnly && (
                          <input
                            type="checkbox"
                            checked={selected.has(project.project_id)}
                            onChange={() => toggleSelectOne(project.project_id)}
                            className="h-3.5 w-3.5 rounded border-gray-300 accent-[#7B1A1A] cursor-pointer"
                          />
                        )}
                      </TableCell>
                      <TableCell className="text-xs font-bold text-gray-400 text-center">
                        {String((currentPage - 1) * itemsPerPage + index + 1).padStart(2, '0')}
                      </TableCell>

                      <TableCell>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono font-bold text-sm text-gray-800 group-hover:text-[#7B1A1A] transition-colors">
                            {project.project_id}
                          </span>
                          {!isReadOnly && (
                            <button
                              type="button"
                              title="แก้ไขรหัส Job ใหญ่"
                              onClick={() => { setRenameTarget(project.project_id); setRenameValue(project.project_id); setRenameError('') }}
                              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-gray-400 hover:bg-red-50 hover:text-[#7B1A1A]"
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          )}
                          {role?.trim().toLowerCase() === 'superadmin' && (progress?.jobs_pending_process ?? 0) > 0 && (
                            <span
                              title={`มี ${progress!.jobs_pending_process} จ๊อบย่อยที่รอเพิ่ม Process`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-300 animate-pulse whitespace-nowrap"
                            >
                              <AlertTriangle className="h-3 w-3 text-amber-600" />
                              รอเพิ่ม Process ({progress!.jobs_pending_process})
                            </span>
                          )}
                        </div>
                      </TableCell>

                      <TableCell>
                        {renderStepBadge(progress)}
                      </TableCell>

                      <TableCell className="text-xs text-gray-600 font-medium">
                        <div className="flex items-center gap-1.5">
                          <Calendar className="h-3.5 w-3.5 text-gray-400" />
                          {formatDate(project.received_date)}
                        </div>
                      </TableCell>

                      <TableCell className="text-xs text-gray-500">
                        <span className="inline-flex items-center gap-1 bg-gray-100 px-2.5 py-0.5 rounded-full text-xs font-mono font-medium text-gray-700">
                          <Clock className="h-3 w-3 text-gray-400" />
                          {formatDuration(progress?.elapsed_seconds ?? 0)}
                        </span>
                      </TableCell>

                      <TableCell className="text-xs text-gray-600 font-medium">
                        {formatDate(project.due_date)}
                      </TableCell>

                      <TableCell>
                        {renderStatusBadge(progress)}
                      </TableCell>

                      <TableCell className="text-center whitespace-nowrap">
                        {renderPrintBadge(progress)}
                      </TableCell>

                      <TableCell className="text-center">
                        <div className="flex items-center justify-center gap-1">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 rounded-full text-[#7B1A1A] hover:bg-red-50 hover:text-[#5C1212] text-xs font-semibold gap-1"
                            onClick={() => openProject(project.project_id)}
                          >
                            <span>ดูรายละเอียด</span>
                            <ExternalLink className="h-3.5 w-3.5" />
                          </Button>
                          {!isReadOnly && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-8 w-8 p-0 rounded-full text-gray-400 hover:bg-red-50 hover:text-red-600"
                              onClick={() => setDeleteTarget(project.project_id)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>

                    {jobsForProject.length > 0 && (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={9} className="bg-amber-50/40 border-l-2 border-amber-300 px-6 py-2.5">
                          {renderMatchedJobs(jobsForProject, '')}
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                  )
                })
              )}
            </TableBody>
          </Table>
          </div>

          {/* Pagination */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between border-t border-gray-100 bg-gray-50/40 px-4 py-3 sm:px-6 sm:py-3.5 gap-3">
            <p className="text-xs text-gray-500">
              แสดงรายการที่ <span className="font-bold text-gray-800">{(currentPage - 1) * itemsPerPage + 1}</span>–
              <span className="font-bold text-gray-800">{Math.min(currentPage * itemsPerPage, filteredCount)}</span> จากทั้งหมด{' '}
              <span className="font-bold text-gray-800">{filteredCount}</span> รายการ
            </p>

            {totalPages > 1 && (
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={currentPage === 1}
                  onClick={() => onPageChange(currentPage - 1)}
                  className="rounded-xl text-xs h-8"
                >
                  ก่อนหน้า
                </Button>
                <span className="sm:hidden px-2 text-xs text-gray-500">หน้า {currentPage}/{totalPages}</span>
                {Array.from({ length: totalPages }, (_, i) => i + 1).map((p) => (
                  <Button
                    key={p}
                    variant={currentPage === p ? 'default' : 'outline'}
                    size="sm"
                    className={`hidden sm:inline-flex w-8 h-8 rounded-xl text-xs ${
                      currentPage === p ? 'bg-[#7B1A1A] hover:bg-[#5C1212] text-white border-none' : ''
                    }`}
                    onClick={() => onPageChange(p)}
                  >
                    {p}
                  </Button>
                ))}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={currentPage === totalPages}
                  onClick={() => onPageChange(currentPage + 1)}
                  className="rounded-xl text-xs h-8"
                >
                  ถัดไป
                </Button>
              </div>
            )}
          </div>
        </>
      )}


      <Dialog open={!!renameTarget} onOpenChange={(v) => { if (!v && !renaming) { setRenameTarget(null); setRenameError('') } }}>
        <DialogContent className="sm:max-w-md rounded-2xl p-6 bg-white border-0 font-sans">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-gray-800 flex items-center gap-2">
              <Pencil className="h-5 w-5 text-[#7B1A1A]" />
              แก้ไขรหัส Job ใหญ่
            </DialogTitle>
            <DialogDescription className="text-gray-500 text-xs mt-1">
              ระบบจะเปลี่ยนรหัส Job ย่อยที่อยู่ภายใต้โปรเจกต์นี้ตามอัตโนมัติ โดยไม่เปลี่ยน Process เวลา สถานะ หรือไฟล์
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <label htmlFor="rename-project-id" className="text-xs font-semibold text-gray-600">รหัสใหม่</label>
              <Input
                id="rename-project-id"
                value={renameValue}
                onChange={(event) => setRenameValue(event.target.value.toUpperCase())}
                disabled={renaming}
                className="font-mono"
                placeholder="เช่น A-0102"
              />
            </div>
            {renameError && <p className="text-xs text-red-600 bg-red-50 px-3 py-2 rounded-lg">{renameError}</p>}
            <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded-lg px-3 py-2">
              ตัวอย่าง: {renameTarget}-001-01 จะเปลี่ยนเป็นรหัสใหม่-001-01 และต้องสร้าง QR/Barcode ใหม่
            </p>
          </div>
          <DialogFooter className="pt-2 flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setRenameTarget(null)} disabled={renaming} className="rounded-full h-9">
              ยกเลิก
            </Button>
            <Button type="button" onClick={handleConfirmRename} disabled={renaming || !renameValue.trim()} className="rounded-full h-9 bg-[#7B1A1A] hover:bg-[#5C1212] text-white px-5 gap-1">
              {renaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pencil className="h-3.5 w-3.5" />}
              {renaming ? 'กำลังเปลี่ยนรหัส...' : 'ยืนยันเปลี่ยนรหัส'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteTarget} onOpenChange={(v) => { if (!v && !deleting) { setDeleteTarget(null); setDeleteError('') } }}>
        <DialogContent className="sm:max-w-sm rounded-2xl p-6 bg-white border-0 font-sans">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-gray-800 flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-red-600" />
              ยืนยันการลบโปรเจค
            </DialogTitle>
            <DialogDescription className="text-gray-500 text-xs mt-1">
              ต้องการลบโปรเจค <span className="font-mono font-bold text-gray-700">{deleteTarget}</span> ใช่หรือไม่?
              การลบจะลบ Job ย่อยที่ผูกอยู่ทั้งหมดด้วย และไม่สามารถย้อนกลับได้
            </DialogDescription>
          </DialogHeader>

          {deleteError && (
            <p className="text-xs text-red-600 bg-red-50 px-3 py-2 rounded-lg">{deleteError}</p>
          )}

          <DialogFooter className="pt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => { setDeleteTarget(null); setDeleteError('') }}
              disabled={deleting}
              className="rounded-full h-9 border-gray-200"
            >
              ยกเลิก
            </Button>
            <Button
              type="button"
              onClick={handleConfirmDelete}
              disabled={deleting}
              className="rounded-full h-9 bg-red-600 hover:bg-red-700 text-white px-5 gap-1"
            >
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              {deleting ? 'กำลังลบ...' : 'ลบโปรเจค'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkDeleteOpen} onOpenChange={(v) => { if (!v && !bulkDeleting) { setBulkDeleteOpen(false); setBulkDeleteError('') } }}>
        <DialogContent className="sm:max-w-sm rounded-2xl p-6 bg-white border-0 font-sans">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-gray-800 flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-red-600" />
              ยืนยันการลบ {selected.size} โปรเจค
            </DialogTitle>
            <DialogDescription className="text-gray-500 text-xs mt-1">
              ต้องการลบโปรเจคที่เลือกไว้ {selected.size} รายการใช่หรือไม่? การลบจะลบ Job ย่อยที่ผูกอยู่ทั้งหมดด้วย และไม่สามารถย้อนกลับได้
            </DialogDescription>
          </DialogHeader>

          {bulkDeleteError && (
            <p className="text-xs text-red-600 bg-red-50 px-3 py-2 rounded-lg">{bulkDeleteError}</p>
          )}

          <DialogFooter className="pt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => { setBulkDeleteOpen(false); setBulkDeleteError('') }}
              disabled={bulkDeleting}
              className="rounded-full h-9 border-gray-200"
            >
              ยกเลิก
            </Button>
            <Button
              type="button"
              onClick={handleConfirmBulkDelete}
              disabled={bulkDeleting}
              className="rounded-full h-9 bg-red-600 hover:bg-red-700 text-white px-5 gap-1"
            >
              {bulkDeleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              {bulkDeleting ? 'กำลังลบ...' : `ลบ ${selected.size} โปรเจค`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
