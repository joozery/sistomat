'use client'

import { useState, useEffect, useRef } from 'react'
import { assignBuCodes, changeBuCode, fetchBuJobs, normalizeBuCode, validateBuCodes } from '@/lib/bu-numbering'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog'
import {
  Loader2, Plus, Layers, Upload, FileText, Box, X,
  CheckCircle2, ChevronRight, ChevronLeft, AlertCircle, Hash, AlertTriangle,
} from 'lucide-react'

interface AddJobDialogProps {
  open: boolean
  onOpenChange: (v: boolean) => void
  parentId: string
  onSuccess: () => void
}

interface BuRow {
  id: string
  files: File[]
  drawingName: string
  jobCode: string       // level2
  level3: string        // level3 (auto or manual)
  level3Touched: boolean
  jobNote: string
  sender: string
  quantity: string
}

type Step = 1 | 2 | 3

const ALLOWED_EXT = ['pdf', 'stl', 'step', 'stp', 'obj', '3mf', 'glb', 'gltf']

function stripExt(name: string) {
  return name.replace(/\.[^./\\]+$/, '')
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function FileIcon({ name }: { name: string }) {
  const ext = name.split('.').pop()?.toLowerCase()
  return ext === 'pdf'
    ? <FileText className="h-4 w-4 text-red-500 shrink-0" />
    : <Box className="h-4 w-4 text-blue-500 shrink-0" />
}

// Job codes are always grouped under a "J" + letter prefix (e.g. "JA-8888") —
// auto-prepend it if someone types the bare form (e.g. "A-8888"), so the job
// hierarchy this creates always lines up with the rest of the project tree
// instead of splitting into a separate, invisible level1 group.
function normalizeJobCode(code: string) {
  const upper = code.toUpperCase()
  if (/^[A-Z]-/.test(upper) && !upper.startsWith('J')) return `J${upper}`
  return upper
}

function suggestLevel2(parentId: string, existingCodes: string[], closedLevel2Codes: Set<string>): string {
  const escapedParent = parentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const level2Pattern = new RegExp(`^${escapedParent}-(\\d{3})(?:-\\d{2,3})?$`)
  const nums = existingCodes
    .map((code) => code.match(level2Pattern)?.[1])
    .filter((value): value is string => Boolean(value))
    .map(Number)
  const latest = nums.length > 0 ? Math.max(...nums) : 1
  let next = latest
  while (closedLevel2Codes.has(`${parentId}-${String(next).padStart(3, '0')}`)) {
    next++
  }
  return `${parentId}-${String(next).padStart(3, '0')}`
}

// หาเลข BU (level3) ถัดไปที่ยังไม่ถูกใช้ภายใต้ level2 เดียวกัน — ต่อจากของเดิมแทนที่จะเริ่ม 01 ใหม่ทุกครั้ง
function nextLevel3Suffix(level2: string, existingCodes: string[]): number {
  const prefix = normalizeBuCode(level2)
  if (!prefix) return 1
  const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`^${escaped}-(\\d{2,3})$`)
  const nums = existingCodes
    .map((c) => normalizeBuCode(c).match(re)?.[1])
    .filter(Boolean).map(Number)
  return nums.length > 0 ? Math.max(...nums) + 1 : 1
}

function uploadOne(
  file: File,
  projectId: string,
  token: string | null,
  onProgress: (pct: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const fd = new FormData()
    fd.append('file', file)
    fd.append('projectId', projectId)
    const xhr = new XMLHttpRequest()
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(JSON.parse(xhr.responseText).publicUrl)
      } else {
        try { reject(new Error(JSON.parse(xhr.responseText).message)) }
        catch { reject(new Error('อัปโหลดไม่สำเร็จ')) }
      }
    }
    xhr.onerror = () => reject(new Error('เชื่อมต่อไม่ได้'))
    xhr.open('POST', '/api/upload')
    xhr.timeout = 120000
    xhr.ontimeout = () => reject(new Error('อัปโหลดใช้เวลานานเกินไป กรุณาลองใหม่'))
    xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    xhr.send(fd)
  })
}

export function AddJobDialog({ open, onOpenChange, parentId, onSuccess }: AddJobDialogProps) {
  const [step, setStep] = useState<Step>(1)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  type SavePhase = 'idle' | 'uploading' | 'creating_jobs' | 'done'
  const [savePhase, setSavePhase] = useState<SavePhase>('idle')
  const [saveStatus, setSaveStatus] = useState({
    uploadCurrent: 0,
    uploadTotal: 0,
    currentFileName: '',
    fileProgress: 0,
    jobCurrent: 0,
    jobTotal: 0,
    currentJobCode: '',
  })

  // Step 1 fields
  const [jobCode, setJobCode] = useState('')   // level2 base (e.g. JA-0298-002)
  const [receivedDate, setReceivedDate] = useState('')
  const [dueDate, setDueDate] = useState('')

  // Step 2 files
  const [files, setFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Step 3 BU rows
  const [rows, setRows] = useState<BuRow[]>([])
  const [batchSender, setBatchSender] = useState('')
  const [syncCode, setSyncCode] = useState(false)
  const [existingCodes, setExistingCodes] = useState<string[]>([])
  const [loadedCodeKey, setLoadedCodeKey] = useState<string | null>(null)
  const [codeLoadError, setCodeLoadError] = useState('')

  // Upload progress
  const [uploadingFileName, setUploadingFileName] = useState('')
  const [uploadIndex, setUploadIndex] = useState(0)
  const [uploadProgress, setUploadProgress] = useState(0)

  useEffect(() => {
    if (!saving) return
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [saving])

  const overallProgressPercent = (() => {
    if (!saving) return 0
    if (savePhase === 'uploading') {
      if (saveStatus.uploadTotal === 0) return 20
      const fileFraction = Math.max(0, (saveStatus.uploadCurrent - 1 + (saveStatus.fileProgress / 100)) / saveStatus.uploadTotal)
      return Math.min(70, Math.max(5, Math.round(fileFraction * 70)))
    }
    if (savePhase === 'creating_jobs') {
      if (saveStatus.jobTotal === 0) return 90
      const jobFraction = saveStatus.jobCurrent / saveStatus.jobTotal
      return Math.min(98, Math.round(70 + (jobFraction * 28)))
    }
    if (savePhase === 'done') return 100
    return 10
  })()

  const checkingCodes = open && loadedCodeKey !== parentId
  useEffect(() => {
    if (!open) return
    const token = localStorage.getItem('token')
    const normalizedParent = normalizeJobCode(parentId)
    // เผื่อมี job เก่าที่ยังไม่ได้ normalize เป็น "J" prefix ค้างอยู่ใน level1 อีกฟอร์มหนึ่ง —
    // ดึงทั้ง 2 ฟอร์มมารวมกัน ไม่งั้นเลข BU ถัดไปจะชนของเดิมที่มองไม่เห็น
    let cancelled = false
    fetchBuJobs(parentId, token).then(allJobs => {
      if (cancelled) return
      const codes = Array.from(new Set(allJobs.map(job => normalizeBuCode(job.job_code))))
      const closedLevel2Codes = new Set(allJobs.filter(job => job.sale_closed_at && job.level2).map(job => normalizeBuCode(job.level2!)))
      setCodeLoadError('')
      setExistingCodes(codes)
      setJobCode(suggestLevel2(normalizedParent, codes, closedLevel2Codes))
    }).catch(error => {
      if (!cancelled) setCodeLoadError(error.message)
    }).finally(() => { if (!cancelled) setLoadedCodeKey(parentId) })
    return () => { cancelled = true }
  }, [open, parentId])

  function reset() {
    setLoadedCodeKey(null)
    setStep(1); setSaving(false); setSaveError('')
    setSavePhase('idle')
    setSaveStatus({
      uploadCurrent: 0,
      uploadTotal: 0,
      currentFileName: '',
      fileProgress: 0,
      jobCurrent: 0,
      jobTotal: 0,
      currentJobCode: '',
    })
    setJobCode(''); setReceivedDate(''); setDueDate('')
    setFiles([]); setFileError(''); setRows([]); setBatchSender(''); setSyncCode(false); setExistingCodes([])
    setUploadingFileName(''); setUploadIndex(0); setUploadProgress(0)
  }

  function handleClose(v: boolean) {
    if (saving) return
    if (!v) reset()
    onOpenChange(v)
  }

  // ── File helpers ──
  function addFiles(list: File[]) {
    const valid: File[] = []; let err = ''
    for (const f of list) {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? ''
      if (!ALLOWED_EXT.includes(ext)) { err = 'รองรับเฉพาะ PDF, STL, STEP, OBJ, 3MF, GLB'; continue }
      valid.push(f)
    }
    setFileError(err)
    if (valid.length) setFiles((prev) => [...prev, ...valid.filter(v => !prev.some(p => p.name === v.name))])
  }

  function removeFile(idx: number) {
    setFiles((prev) => prev.filter((_, i) => i !== idx))
  }

  // ── Step navigation ──
  function goStep2(e: React.FormEvent) {
    e.preventDefault()
    if (!jobCode.trim() || checkingCodes || codeLoadError) return
    setSaveError('')
    setStep(2)
  }

  function goStep3() {
    // group files by base name
    const groups = new Map<string, File[]>()
    for (const f of files) {
      const base = stripExt(f.name)
      if (!groups.has(base)) groups.set(base, [])
      groups.get(base)!.push(f)
    }
    const startSuffix = nextLevel3Suffix(jobCode, existingCodes)
    const buRows: BuRow[] = Array.from(groups.entries()).map(([base, grpFiles], i) => ({
      id: `${base}-${i}`,
      files: grpFiles,
      drawingName: base,
      jobCode: jobCode.trim(),
      level3: `${jobCode.trim()}-${String(startSuffix + i).padStart(2, '0')}`,
      level3Touched: false,
      jobNote: '',
      sender: batchSender,
      quantity: '1',
    }))
    setRows(prev => assignBuCodes(buRows.map(row => {
      const old = prev.find(item => item.id === row.id)
      return old ? { ...old, files: row.files } : row
    }), existingCodes))
    setStep(3)
  }

  function updateRow(id: string, patch: Partial<BuRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  // ── Save all ──
  const is3D = (name: string) =>
    ['stl', 'step', 'stp', 'obj', '3mf', 'glb', 'gltf'].includes(name.split('.').pop()?.toLowerCase() ?? '')

  async function handleSaveAll() {
    if (checkingCodes || codeLoadError) return
    const numberingError = validateBuCodes(rows, existingCodes)
    if (numberingError) { setSaveError(numberingError); return }
    for (const r of rows) {
      if (!r.level3.trim() && !r.jobCode.trim()) {
        setSaveError(`กรุณากรอกเลข BU สำหรับ "${r.drawingName}"`)
        return
      }
    }
    setSaving(true)
    setSaveError('')
    setSavePhase('uploading')

    const token = localStorage.getItem('token')

    try {
      const parents = Array.from(new Set(rows.map(row => normalizeBuCode(row.jobCode).match(/^([A-Z]+-\d{3,4})/)?.[1]).filter((parent): parent is string => Boolean(parent))))
      const latest = (await Promise.all(parents.map(parent => fetchBuJobs(parent, token)))).flat().map(job => job.job_code)
      const conflict = validateBuCodes(rows, latest)
      if (conflict) { setExistingCodes(latest); throw new Error(conflict) }

      const tasks: { rowIdx: number; file: File }[] = []
      rows.forEach((r, rowIdx) => {
        r.files.forEach((file) => {
          tasks.push({ rowIdx, file })
        })
      })

      const totalFiles = tasks.length
      setSaveStatus({
        uploadCurrent: 0,
        uploadTotal: totalFiles,
        currentFileName: tasks[0]?.file.name || '',
        fileProgress: 0,
        jobCurrent: 0,
        jobTotal: rows.length,
        currentJobCode: '',
      })

      const rowUploadsMap = new Map<number, { file_url: string; file_name: string }[]>()
      rows.forEach((_, idx) => rowUploadsMap.set(idx, []))

      if (totalFiles > 0) {
        let taskCursor = 0
        let completedFiles = 0
        const poolSize = Math.min(3, totalFiles)

        const worker = async () => {
          while (taskCursor < tasks.length) {
            const currentIdx = taskCursor++
            const { rowIdx, file } = tasks[currentIdx]

            setSaveStatus(prev => ({
              ...prev,
              uploadCurrent: completedFiles + 1,
              currentFileName: file.name,
              fileProgress: 0,
            }))

            const url = await uploadOne(file, parentId, token, (pct) => {
              setSaveStatus(prev => (prev.currentFileName === file.name ? { ...prev, fileProgress: pct } : prev))
            })

            rowUploadsMap.get(rowIdx)!.push({ file_url: url, file_name: file.name })
            completedFiles++
            setSaveStatus(prev => ({
              ...prev,
              uploadCurrent: completedFiles,
              fileProgress: 100,
            }))
          }
        }

        await Promise.all(Array.from({ length: poolSize }, () => worker()))
      }

      setSavePhase('creating_jobs')
      const skipped: string[] = []

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]
        const uploaded = rowUploadsMap.get(i) ?? []
        const primary = uploaded.find((f) => is3D(f.file_name)) ?? uploaded[0]
        const fullCode = normalizeJobCode(r.level3.trim() || r.jobCode.trim())

        setSaveStatus(prev => ({
          ...prev,
          jobCurrent: i + 1,
          jobTotal: rows.length,
          currentJobCode: `${fullCode}${r.drawingName ? ` (${r.drawingName})` : ''}`,
        }))

        const res = await fetch('/api/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            job_code: fullCode,
            job_note: r.jobNote.trim(),
            sender: r.sender.trim(),
            drawing_name: r.drawingName.trim(),
            quantity: Number(r.quantity) || 1,
            received_date: receivedDate,
            due_date: dueDate,
            status: 'กำลังดำเนินการ',
            file_url: primary?.file_url ?? null,
            file_name: primary?.file_name ?? null,
            attachments: uploaded.length ? uploaded : null,
          }),
        })

        if (!res.ok) {
          if (res.status === 409) { skipped.push(fullCode); continue }
          const d = await res.json()
          throw new Error(d.message || `สร้าง "${fullCode}" ไม่สำเร็จ`)
        }
      }

      setSavePhase('done')
      reset(); onOpenChange(false); onSuccess()
      if (skipped.length) alert(`ข้าม ${skipped.length} Job ที่มีเลขซ้ำ: ${skipped.join(', ')}`)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด')
    } finally {
      setSaving(false)
      setSavePhase('idle')
    }
  }

  // ── Save without files (step 2 skip) ──
  async function saveWithoutFiles() {
    setSaving(true); setSaveError('')
    setSavePhase('creating_jobs')
    setSaveStatus(prev => ({ ...prev, jobCurrent: 1, jobTotal: 1, currentJobCode: normalizeJobCode(jobCode.trim()) }))
    const token = localStorage.getItem('token')
    try {
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          job_code: normalizeJobCode(jobCode.trim()),
          drawing_name: '',
          quantity: 1,
          received_date: receivedDate,
          due_date: dueDate,
          status: 'กำลังดำเนินการ',
        }),
      })
      const d = await res.json()
      if (!res.ok) throw new Error(d.message || 'เกิดข้อผิดพลาด')
      setSavePhase('done')
      reset(); onOpenChange(false); onSuccess()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'เกิดข้อผิดพลาด')
    } finally {
      setSaving(false)
      setSavePhase('idle')
    }
  }

  const stepLabels = ['ข้อมูล Job', 'แนบไฟล์', 'กำหนดเลข Job'] as const

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent
        onInteractOutside={(e) => {
          if (saving) e.preventDefault()
        }}
        onEscapeKeyDown={(e) => {
          if (saving) e.preventDefault()
        }}
        className="sm:max-w-2xl rounded-2xl p-4 sm:p-6 bg-white border-0 font-sans max-h-[90vh] flex flex-col scrollbar-hide overflow-hidden"
      >
        <DialogHeader>
          <DialogTitle className="text-xl font-bold text-gray-800 flex items-center gap-2">
            <Layers className="h-5 w-5 text-[#7B1A1A]" />
            เพิ่ม Job ย่อย
          </DialogTitle>
          <DialogDescription className="text-gray-500 text-xs mt-1">
            สร้าง Job ใต้ <span className="font-mono font-semibold text-gray-700">{parentId}</span>
          </DialogDescription>
        </DialogHeader>

        {/* Step indicator */}
        <div className="flex items-center gap-2 py-1 shrink-0">
          {stepLabels.map((label, i) => (
            <div key={label} className="flex items-center gap-2">
              <div className={`flex items-center justify-center w-6 h-6 rounded-full text-xs font-bold transition-colors shrink-0 ${
                step > i + 1 ? 'bg-emerald-500 text-white' :
                step === i + 1 ? 'bg-[#7B1A1A] text-white' : 'bg-gray-100 text-gray-400'
              }`}>
                {step > i + 1 ? <CheckCircle2 className="h-3.5 w-3.5" /> : i + 1}
              </div>
              <span className={`text-xs font-medium whitespace-nowrap ${step === i + 1 ? 'text-gray-800' : 'text-gray-400'}`}>{label}</span>
              {i < stepLabels.length - 1 && <ChevronRight className="h-3.5 w-3.5 text-gray-300" />}
            </div>
          ))}
        </div>

        {/* ── Step 1: ข้อมูล Job ── */}
        {step === 1 && (
          <form onSubmit={goStep2} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-gray-700">Job Code (Level 2) <span className="text-red-500">*</span></Label>
              <Input
                value={jobCode} onChange={(e) => setJobCode(e.target.value)}
                placeholder={`${parentId}-001`}
                className="rounded-xl h-10 text-sm border-gray-200 font-mono"
                required
              />
              <p className="text-[10px] text-gray-400">รูปแบบ: {parentId}-XXX</p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-gray-700">วันรับงาน</Label>
                <Input type="date" value={receivedDate} onChange={(e) => setReceivedDate(e.target.value)} className="rounded-xl h-10 text-sm border-gray-200" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-gray-700">กำหนดส่งมอบ</Label>
                <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className="rounded-xl h-10 text-sm border-gray-200" />
              </div>
            </div>

            {checkingCodes && (
              <div className="flex items-center gap-2 text-xs text-gray-500 bg-gray-50 px-3 py-2 rounded-lg">
                <Loader2 className="h-4 w-4 animate-spin text-[#7B1A1A]" />
                กำลังโหลดและตรวจสอบเลข Job เดิม...
              </div>
            )}
            {codeLoadError && <p className="text-xs text-red-600 bg-red-50 px-3 py-2 rounded-lg">{codeLoadError}</p>}
            <DialogFooter className="pt-2 flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => handleClose(false)} className="rounded-full h-10 border-gray-200">ยกเลิก</Button>
              <Button type="submit" disabled={checkingCodes || Boolean(codeLoadError)} className="rounded-full h-10 bg-[#7B1A1A] hover:bg-[#5C1212] text-white px-6 gap-1">
                {checkingCodes && <Loader2 className="h-4 w-4 animate-spin mr-1" />}
                ถัดไป <ChevronRight className="h-4 w-4" />
              </Button>
            </DialogFooter>
          </form>
        )}

        {/* ── Step 2: แนบไฟล์ ── */}
        {step === 2 && (
          <>
            <div className="space-y-4 py-2 flex-1 overflow-y-auto">
              <input
                ref={fileInputRef} type="file" multiple
                accept=".pdf,.stl,.step,.stp,.obj,.3mf,.glb,.gltf"
                className="hidden"
                onChange={(e) => { if (e.target.files) addFiles(Array.from(e.target.files)); e.target.value = '' }}
              />
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); addFiles(Array.from(e.dataTransfer.files)) }}
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed rounded-xl p-6 text-center cursor-pointer border-gray-200 hover:border-[#7B1A1A]/50 hover:bg-red-50/20 transition-colors"
              >
                <div className="flex flex-col items-center gap-2">
                  <div className="w-12 h-12 rounded-xl bg-gray-100 flex items-center justify-center">
                    <Upload className="h-6 w-6 text-gray-400" />
                  </div>
                  <p className="text-sm font-medium text-gray-700">คลิกหรือลากไฟล์มาวาง (เลือกได้หลายไฟล์)</p>
                  <p className="text-xs text-gray-400">PDF, STL, STEP, OBJ, 3MF, GLB — ไฟล์ชื่อเดียวกันรวมเป็น BU เดียว</p>
                </div>
              </div>

              {fileError && (
                <div className="flex items-center gap-2 text-red-600 text-xs bg-red-50 px-3 py-2 rounded-lg">
                  <AlertCircle className="h-4 w-4 shrink-0" /> {fileError}
                </div>
              )}

              {files.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-gray-600">
                    ไฟล์ที่เลือก ({files.length}) — จะสร้างเป็น{' '}
                    <span className="text-[#7B1A1A]">{new Set(files.map((f) => stripExt(f.name))).size} BU</span>
                  </p>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {files.map((f, idx) => (
                      <div key={`${f.name}-${idx}`} className="flex items-center gap-3 rounded-xl border border-gray-200 px-3 py-2">
                        <FileIcon name={f.name} />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-gray-800 truncate">{f.name}</p>
                          <p className="text-xs text-gray-400">{formatBytes(f.size)}</p>
                        </div>
                        <button type="button" onClick={() => removeFile(idx)} className="p-1 rounded-full hover:bg-gray-200 text-gray-400 hover:text-gray-600 shrink-0">
                          <X className="h-4 w-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {(saveError || codeLoadError) && (
              <div className="flex items-center gap-2 text-red-600 text-xs bg-red-50 px-3 py-2 rounded-lg shrink-0">
                <AlertCircle className="h-4 w-4 shrink-0" /> {saveError || codeLoadError}
              </div>
            )}

            <DialogFooter className="flex justify-between gap-2 shrink-0">
              <Button type="button" variant="outline" onClick={() => setStep(1)} className="rounded-full h-10 border-gray-200 gap-1">
                <ChevronLeft className="h-4 w-4" /> ย้อนกลับ
              </Button>
              <div className="flex gap-2">
                <Button type="button" variant="outline" onClick={saveWithoutFiles} disabled={saving} className="rounded-full h-10 border-gray-200 text-gray-600 text-xs">
                  {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                  ข้ามไฟล์ / บันทึกอย่างเดียว
                </Button>
                <Button type="button" onClick={goStep3} disabled={files.length === 0} className="rounded-full h-10 bg-[#7B1A1A] hover:bg-[#5C1212] text-white px-6 gap-1">
                  ถัดไป <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </DialogFooter>
          </>
        )}

        {/* ── Step 3: กำหนดเลข BU ── */}
        {step === 3 && (
          <>
            <div className="space-y-4 py-2 flex-1 overflow-y-auto">
              <div className="flex items-center justify-between">
                <p className="text-xs text-gray-400">แต่ละกลุ่มไฟล์จะกลายเป็น 1 BU — ตรวจสอบและแก้เลขได้</p>
                {rows.length > 1 && (
                  <label className="flex items-center gap-2 cursor-pointer shrink-0 ml-3">
                    <div
                      onClick={() => {
                        const next = !syncCode; setSyncCode(next)
                        if (next && rows[0]?.jobCode.trim()) {
                          const base = rows[0].jobCode.trim()
                          setRows(prev => assignBuCodes(prev.map(row => ({ ...row, jobCode: base })), existingCodes))
                        }
                      }}
                      className={`relative w-9 h-5 rounded-full transition-colors cursor-pointer ${syncCode ? 'bg-[#7B1A1A]' : 'bg-gray-200'}`}
                    >
                      <div className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${syncCode ? 'translate-x-4' : 'translate-x-0.5'}`} />
                    </div>
                    <span className="text-xs font-medium text-gray-600 whitespace-nowrap">ใช้เลข Job เดียวกันทุกแถว</span>
                  </label>
                )}
              </div>

              <div className="rounded-xl border border-[#7B1A1A]/20 bg-red-50/40 p-3 space-y-1.5">
                <Label className="text-[11px] font-semibold text-gray-700">ผู้สั่งงาน (ใช้กับทุก Job ในรอบนี้)</Label>
                <Input
                  placeholder="ชื่อผู้สั่งงาน"
                  value={batchSender}
                  onChange={(e) => {
                    const value = e.target.value
                    setBatchSender(value)
                    setRows(prev => prev.map(row => ({ ...row, sender: value })))
                  }}
                  className="rounded-lg h-9 text-sm border-gray-200 bg-white"
                />
                <p className="text-[11px] text-gray-500">ชื่อจะถูกบันทึกให้ Job ย่อยทุกตัวที่เพิ่มในรอบนี้</p>
              </div>

              <p className="text-xs text-gray-500">แก้ BU แถวแรกของกลุ่มเพื่อรันแถวถัดไปอัตโนมัติ โดยข้ามเลขที่ใช้แล้ว{checkingCodes ? ' — กำลังตรวจเลขเดิม...' : ''}</p>
              <div className="space-y-3">
                {rows.map((r, rowIdx) => {
                  const fullCode = r.level3.trim() || r.jobCode.trim()
                  const displayCode = [fullCode, r.jobNote.trim()].filter(Boolean).join('-')
                  return (
                    <div key={r.id} className="rounded-xl border border-gray-200 p-3 space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {r.files.map((f) => (
                          <div key={f.name} className="flex items-center gap-1.5 bg-gray-50 border border-gray-100 rounded-lg px-2 py-1">
                            <FileIcon name={f.name} />
                            <span className="text-xs text-gray-500 truncate max-w-[180px]">{f.name}</span>
                          </div>
                        ))}
                        {fullCode && (
                          <span className="ml-auto font-mono text-[11px] bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full shrink-0">
                            {displayCode}
                          </span>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-[11px] font-semibold text-gray-600">ชื่อ Drawing</Label>
                        <Input value={r.drawingName} onChange={(e) => updateRow(r.id, { drawingName: e.target.value })} className="rounded-lg h-9 text-sm border-gray-200" />
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                        <div className="space-y-1.5">
                          <Label className="text-[11px] font-semibold text-gray-600 flex items-center gap-1">
                            <Hash className="h-3 w-3" /> Level 2 (Job)
                          </Label>
                          <Input
                            placeholder={`${parentId}-001`}
                            value={r.jobCode}
                            disabled={syncCode && rowIdx > 0}
                            onChange={(e) => {
                              const code = e.target.value
                              setRows(prev => assignBuCodes(prev.map(row =>
                                syncCode || row.id === r.id ? { ...row, jobCode: code } : row
                              ), existingCodes))
                            }}
                            className={`rounded-lg h-9 text-sm border-gray-200 font-mono ${syncCode && rowIdx > 0 ? 'bg-gray-50 text-gray-400' : ''}`}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-[11px] font-semibold text-gray-600 flex items-center gap-1">
                            <Hash className="h-3 w-3" /> Level 3 (BU) <span className="text-gray-400 font-normal">(auto)</span>
                          </Label>
                          <Input
                            placeholder="auto"
                            value={r.level3}
                            onChange={(e) => setRows(prev => changeBuCode(prev, r.id, e.target.value, existingCodes))}
                            className={`rounded-lg h-9 text-sm border-gray-200 font-mono ${!r.level3Touched && r.level3 ? 'text-emerald-700 bg-emerald-50/50' : ''}`}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label className="text-[11px] font-semibold text-gray-600">หมายเหตุ</Label>
                          <Input
                            placeholder="เช่น ตัดแมท"
                            value={r.jobNote}
                            onChange={(e) => updateRow(r.id, { jobNote: e.target.value })}
                          className="rounded-lg h-9 text-sm border-gray-200"
                        />
                      </div>
                        <div className="space-y-1.5">
                          <Label className="text-[11px] font-semibold text-gray-600">จำนวน</Label>
                          <Input
                            type="number"
                            min={1}
                            placeholder="1"
                            value={r.quantity}
                            onChange={(e) => updateRow(r.id, { quantity: e.target.value })}
                            className="rounded-lg h-9 text-sm border-gray-200"
                          />
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>

            {(saveError || codeLoadError) && (
              <div className="flex items-center gap-2 text-red-600 text-xs bg-red-50 px-3 py-2 rounded-lg shrink-0">
                <AlertCircle className="h-4 w-4 shrink-0" /> {saveError || codeLoadError}
              </div>
            )}

            <DialogFooter className="flex justify-between gap-2 shrink-0">
              <Button type="button" variant="outline" onClick={() => setStep(2)} disabled={saving} className="rounded-full h-10 border-gray-200 gap-1">
                <ChevronLeft className="h-4 w-4" /> ย้อนกลับ
              </Button>
              <Button type="button" onClick={handleSaveAll} disabled={saving || checkingCodes || Boolean(codeLoadError)} className="rounded-full h-10 bg-[#7B1A1A] hover:bg-[#5C1212] text-white px-6">
                {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Plus className="h-4 w-4 mr-1" />}
                {saving ? 'กำลังบันทึก...' : `${rows.length} Drawing`}
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Processing & Lock Overlay */}
        {saving && (
          <div className="absolute inset-0 bg-white/95 backdrop-blur-md z-50 flex flex-col items-center justify-center p-6 text-center select-none animate-in fade-in duration-200">
            <div className="max-w-md w-full flex flex-col items-center space-y-4">
              <div className="relative">
                <div className="absolute -inset-2 rounded-full bg-red-100 animate-ping opacity-60" />
                <div className="relative w-16 h-16 rounded-full bg-red-50 border-2 border-[#7B1A1A]/30 flex items-center justify-center shadow-inner">
                  {savePhase === 'uploading' && <Upload className="h-8 w-8 text-[#7B1A1A] animate-bounce" />}
                  {savePhase === 'creating_jobs' && <Loader2 className="h-8 w-8 text-[#7B1A1A] animate-spin" />}
                  {savePhase === 'done' && <CheckCircle2 className="h-8 w-8 text-emerald-600" />}
                </div>
              </div>

              <div className="space-y-1">
                <h3 className="text-lg font-bold text-gray-800 tracking-tight">
                  {savePhase === 'uploading' && `กำลังอัปโหลดไฟล์ Drawing (${saveStatus.uploadCurrent}/${saveStatus.uploadTotal})`}
                  {savePhase === 'creating_jobs' && `กำลังสร้าง Job ย่อย (${saveStatus.jobCurrent}/${saveStatus.jobTotal})`}
                  {savePhase === 'done' && 'เสร็จสิ้นเรียบร้อย'}
                </h3>
                <p className="text-xs text-gray-500 font-mono truncate max-w-sm">
                  {savePhase === 'uploading' && (saveStatus.currentFileName || 'กำลังเตรียมส่งไฟล์...')}
                  {savePhase === 'creating_jobs' && `รหัส Job: ${saveStatus.currentJobCode || '...'}`}
                  {savePhase === 'done' && 'กำลังอัปเดตรายการ...'}
                </p>
              </div>

              <div className="w-full space-y-1.5 pt-1">
                <div className="flex justify-between items-center text-xs font-semibold text-gray-600">
                  <span>ความคืบหน้ารวม</span>
                  <span className="text-[#7B1A1A] font-mono">{overallProgressPercent}%</span>
                </div>
                <div className="w-full h-2.5 bg-gray-100 rounded-full overflow-hidden p-0.5 border border-gray-200">
                  <div
                    className="h-full bg-gradient-to-r from-[#7B1A1A] to-[#a32a2a] rounded-full transition-all duration-300"
                    style={{ width: `${overallProgressPercent}%` }}
                  />
                </div>
              </div>

              {savePhase === 'uploading' && saveStatus.uploadTotal > 0 && (
                <div className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2 text-left space-y-1">
                  <div className="flex justify-between text-[11px] text-gray-500">
                    <span className="truncate max-w-[240px] font-medium">{saveStatus.currentFileName}</span>
                    <span className="font-mono">{saveStatus.fileProgress}%</span>
                  </div>
                  <div className="w-full h-1 bg-gray-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#7B1A1A] rounded-full transition-all duration-200"
                      style={{ width: `${saveStatus.fileProgress}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="bg-amber-50 border border-amber-300/80 rounded-xl p-3 flex items-start gap-2.5 text-left text-amber-900 mt-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="text-xs leading-relaxed">
                  <span className="font-bold">กรุณารอสักครู่ ห้ามปิดหน้าต่างหรือรีเฟรชเบราว์เซอร์:</span> ระบบกำลังประมวลผลไฟล์ Drawing และเชื่อมโยงฐานข้อมูล Job
                </div>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
