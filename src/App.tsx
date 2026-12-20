import React, { useState, useEffect, useCallback, useRef, useMemo, createContext, useContext } from 'react'
import './i18n'
import { useTranslation } from 'react-i18next'
import {
  LayoutDashboard, Users, Vote, ChevronRight, ChevronLeft, ChevronDown, LogOut,
  Plus, Trash2, Edit2, Check, X, Search, Download, Send, Phone,
  ShieldCheck, MessageCircle, UserCheck, Loader2, TrendingUp,
  DollarSign, Handshake, Trophy, CheckCircle2, Presentation,
  Instagram, Linkedin, Facebook, Globe, Upload, Camera, MessageSquare, Calendar, Menu, Settings, Mail, KeyRound, ClipboardList
} from 'lucide-react'
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts'
import confetti from 'canvas-confetti'
import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { motion, AnimatePresence } from 'framer-motion'
import { pickDefaultMeeting } from './pickMeeting'
import AdmissionSection from './Admission'
import GuestEditModal, { type GuestPatch } from './GuestEdit'

const cn = (...args: Parameters<typeof clsx>) => twMerge(clsx(...args))
const RED = '#dc2626'

// ─── Types ─────────────────────────────────────────────────────────────────

interface Guest {
  id: string
  name: string
  phone: string
  email: string
  specialty: string
  invitedBy: string
  meetingDate: string
  paid: number
  waSent: number
  wa_enabled: number
  createdAt: string
  confirmed: number
  confirmed_at: string
  source?: string
  needs_review?: number
  guest_type?: string
  candidate_id?: number | null
  visits12m?: number
  visitsAll?: number
}

interface Member {
  id: number
  name: string
  profession: string
  profession_he?: string
  name_he?: string
  phone: string
  birthday: string
  active: number
  photo?: string
  password_set_at?: string | null
  password_sent_at?: string | null
  last_login_at?: string | null
}

interface PositionDef { id: number; code: string; name_he: string; name_ru: string; name_en: string; grants_admin: number; notify_unconfirmed: number }
interface PositionAssignment { position_id: number; is_head: number }
const positionName = (p: PositionDef, lang: string) =>
  (lang === 'he' ? p.name_he : lang === 'ru' ? p.name_ru : p.name_en) || p.name_en || p.name_ru || p.name_he || p.code

interface MemberSocial {
  platform: string
  url: string
  label?: string
}

interface MeetingStatEntry {
  id: number
  meeting_date: string
  meetings_1on1: number
  referrals: number
  closed_deals: number
  deal_amount: number
  created_at: string
}

interface StatTotals {
  total_1on1: number
  total_referrals: number
  total_deals: number
  total_amount: number
}

interface YearBucket extends StatTotals {
  label: string
  start: string
  end: string
}

interface PendingRow {
  localId: number
  meetings_1on1: number
  referrals: number
  closed_deals: number
  deal_amount: number
}

interface VoteWinner {
  date: string
  winner_name: string
  votes: number
}

interface VotingStatus {
  open: boolean
  voteCount: number
  expected: number
  meetingDate: string
}

interface VoteResult {
  candidateId: number
  candidateName: string
  votes: number
}

interface GuestStat {
  date: string
  total: number
  paid: number
}

interface Presentation {
  id: number
  meeting_date: string
  member_id?: number | null
  member_name: string
  member_profession?: string
  member_photo?: string
  change_description?: string
  notes: string
  status?: string
}

type Section = 'dashboard' | 'guests' | 'members' | 'voting' | 'group-value' | 'presentations' | 'group-settings' | 'mail-review' | 'messages' | 'admission'
type Period = 'week' | 'month' | 'quarter' | 'year' | 'all'

// ─── API helpers ────────────────────────────────────────────────────────────

// Two entries share this bundle: /admin (a group admin) and /owner (the platform owner, task 17g).
// The group admin's group is decided by the SERVER from the token: the browser never names a group there.
// The owner names the group of every request with X-Group-Id; that is the group opened in the panel
// (empty while the owner looks at the list of groups).
const OWNER_PAGE = typeof window !== 'undefined' && window.location.pathname.replace(/\/+$/, '') === '/owner'
const TOKEN_KEY = OWNER_PAGE ? 'owner_token' : 'admin_token'
let selectedGroupId = ''

async function api(path: string, opts?: RequestInit) {
  const token = localStorage.getItem(TOKEN_KEY)
  const res = await fetch(path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      // an explicit ?group_id= in the path (reading another group on purpose) wins over the opened group
      ...(OWNER_PAGE && selectedGroupId && !/[?&]group_id=/.test(path) ? { 'X-Group-Id': selectedGroupId } : {}),
      ...(opts?.headers || {}),
    },
  })
  if (res.status === 401) {
    localStorage.removeItem(TOKEN_KEY)
    window.location.reload()
  }
  return res
}

// Authenticated file download: a plain <a href="/api/..."> cannot send the Bearer token.
async function downloadFile(path: string, filename: string) {
  const res = await api(path)
  if (!res.ok) { alert(`HTTP ${res.status}`); return }
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function useIsMobile(maxWidth = 640) {
  const query = `(max-width: ${maxWidth}px)`
  const [mobile, setMobile] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const onChange = () => setMobile(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [query])
  return mobile
}

function waPhone(phone: string) {
  return phone.replace(/\D/g, '').replace(/^0/, '972')
}

function parseDateStr(str: string): number {
  const parts = str.split('/')
  if (parts.length < 3) {
    const year = new Date().getFullYear()
    return new Date(year, parseInt(parts[1]) - 1, parseInt(parts[0])).getTime()
  }
  const year = parseInt(parts[2]) < 100 ? 2000 + parseInt(parts[2]) : parseInt(parts[2])
  return new Date(year, parseInt(parts[1]) - 1, parseInt(parts[0])).getTime()
}

// Phones, links and other LTR-only strings must not be reordered by the RTL (he) layout.
// Inputs keep the page-side alignment: right in he, left in ru/en.
const LTR_INPUT = 'rtl:text-right'
// Previous/next arrow that points the right way in RTL (he): prev = ">", next = "<".
function NavChevron({ dir, size }: { dir: 'prev' | 'next'; size: number }) {
  const { i18n } = useTranslation()
  const left = (dir === 'prev') !== (i18n.language === 'he')
  return left ? <ChevronLeft size={size} /> : <ChevronRight size={size} />
}
function Ltr({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span dir="ltr" className={cn('inline-block', className)}>{children}</span>
}

function formatPhoneDisplay(phone: string): string {
  if (!phone) return ''
  let digits = phone.replace(/\D/g, '')
  if (digits.startsWith('972')) digits = '0' + digits.slice(3)
  if (digits.length === 10) return `${digits.slice(0,3)}-${digits.slice(3,6)}-${digits.slice(6)}`
  return phone
}

// ─── Login ──────────────────────────────────────────────────────────────────

function LoginScreen({ onLogin }: { onLogin: () => void }) {
  const { t } = useTranslation()
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true); setError('')
    try {
      const res = await fetch(OWNER_PAGE ? '/api/owner/login' : '/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      const data = await res.json()
      if (res.ok && data.token) { localStorage.setItem(TOKEN_KEY, data.token); onLogin() }
      else setError(data.error || t('login.wrongPassword'))
    } catch { setError(t('login.connectionError')) }
    setLoading(false)
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-100">
      <div className="bg-white rounded-2xl shadow-xl p-10 w-full max-w-sm">
        <div className="text-center mb-8">
          <span className="font-black text-3xl tracking-wider" style={{ color: RED }}>BNI</span>
          <p className="text-xs font-semibold text-gray-400 tracking-widest uppercase mt-1">{OWNER_PAGE ? 'OWNER' : 'ADMIN'}</p>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <input type="password" value={password} onChange={e => setPassword(e.target.value)}
            placeholder={t('login.password')} autoFocus
            className="w-full border border-gray-200 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-red-500 focus:ring-2 focus:ring-red-100" />
          {error && <p className="text-red-500 text-sm">{error}</p>}
          <button type="submit" disabled={loading || !password}
            className="w-full py-3 rounded-xl text-white text-sm font-semibold disabled:opacity-50"
            style={{ background: RED }}>
            {loading ? t('login.signingIn') : t('login.signIn')}
          </button>
        </form>
      </div>
    </div>
  )
}

// Who is signed in (task 18): a member sees everything of his group but changes only his own card, so every
// editing control is hidden for him (the server refuses the writes anyway).
interface Me { role: 'owner' | 'admin' | 'member'; member_id: number | null; group_id: number | null; name: string | null }
const MeCtx = createContext<{ me: Me | null; profileSignal: number; openProfile: () => void }>({ me: null, profileSignal: 0, openProfile: () => {} })
const useMe = () => useContext(MeCtx).me
const useRO = () => useContext(MeCtx).me?.role === 'member'

// ─── Sidebar ────────────────────────────────────────────────────────────────

// ─── Language Switcher ───────────────────────────────────────────────────────

// The group the screens work on (the name always comes from the group's own settings). `owner`: opened from the owner panel.
interface GroupRow { id: number; slug: string; name: string; status: 'setup' | 'active'; default_language: string }
const GroupCtx = createContext<{ current: GroupRow | null; reload: () => Promise<void>; owner: boolean; back: () => void }>(
  { current: null, reload: async () => {}, owner: false, back: () => {} })
const useGroups = () => useContext(GroupCtx)
function useGroupName(): string { return useGroups().current?.name || '' }

function GroupNameLabel() { return <>{useGroupName()}</> }

function LangSwitcher({ collapsed = false }: { collapsed?: boolean }) {
  const { i18n } = useTranslation()
  const LANGS = [
    { code: 'en', label: 'EN' },
    { code: 'ru', label: 'RU' },
    { code: 'he', label: 'HE' },
  ]
  const changeLang = (lang: string) => {
    i18n.changeLanguage(lang)
    try { localStorage.setItem('lang', lang) } catch { /* private mode: the choice lasts until reload */ }
    document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr'
    document.documentElement.lang = lang
  }
  return (
    <div dir="ltr" className={cn('flex gap-1 min-w-0 max-w-full', collapsed ? 'flex-col items-stretch w-full' : 'flex-wrap justify-center')}>
      {LANGS.map(l => (
        <button key={l.code} onClick={() => changeLang(l.code)} title={l.label}
          className={cn('font-medium transition-colors rounded-lg text-center',
            collapsed ? 'text-[10px] px-0 py-1 w-full' : 'text-xs px-2 py-1 min-w-0',
            i18n.language === l.code ? 'text-white' : 'bg-white/10 text-white/60 hover:bg-white/20 hover:text-white')}
          style={i18n.language === l.code ? { background: RED } : {}}>
          {l.label}
        </button>
      ))}
    </div>
  )
}

// ─── Sidebar ─────────────────────────────────────────────────────────────────

function Sidebar({ section, collapsed, onNav, onCollapse, onLogout, wahaOk, onWaha }:
  { section: Section; collapsed: boolean; onNav: (s: Section) => void; onCollapse: () => void; onLogout: () => void; wahaOk?: boolean | null; onWaha?: () => void }) {
  const { t, i18n } = useTranslation()
  const isRtl = i18n.language === 'he'
  const groupName = useGroupName()
  const owner = useGroups().owner
  const ro = useRO()
  const mectx = useContext(MeCtx)

  const NAV: { id: Section; label: string; icon: React.ReactNode }[] = [
    { id: 'dashboard',     label: 'Dashboard',              icon: <LayoutDashboard size={18} /> },
    { id: 'guests',        label: t('nav.guests'),           icon: <Users size={18} /> },
    { id: 'members',       label: t('nav.members'),          icon: <UserCheck size={18} /> },
    { id: 'voting',        label: t('nav.voting'),           icon: <Vote size={18} /> },
    { id: 'group-value',   label: 'Group Value',             icon: <TrendingUp size={18} /> },
    { id: 'presentations', label: t('nav.presentations'),    icon: <Presentation size={18} /> },
    { id: 'admission',     label: t('admission.tab'),        icon: <ClipboardList size={18} /> },
    { id: 'mail-review',   label: t('ui.mailReview'),        icon: <Mail size={18} /> },
    { id: 'messages',      label: t('msg.tab'),              icon: <MessageSquare size={18} /> },
    { id: 'group-settings', label: t('ui.groupSettings'),     icon: <Settings size={18} /> },
  ]

  return (
    <div className={cn('h-screen bg-gray-900 text-white flex flex-col fixed top-0 z-50 transition-all duration-300',
      isRtl ? 'right-0' : 'left-0',
      collapsed ? 'w-16' : 'w-60')}>
      <div className="px-4 py-5 border-b border-white/10 flex items-center justify-between flex-shrink-0">
        {!collapsed && (
          <div>
            <span className="font-black text-xl tracking-wider" style={{ color: RED }}>BNI</span>
            <p className="text-[10px] font-semibold text-white/40 tracking-widest uppercase mt-0.5">{groupName}</p>
          </div>
        )}
        <button onClick={onCollapse} className="p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/10 ml-auto">
          {collapsed
            ? (isRtl ? <ChevronLeft size={16} /> : <ChevronRight size={16} />)
            : (isRtl ? <ChevronRight size={16} /> : <ChevronLeft size={16} />)
          }
        </button>
      </div>
      <nav className="flex-1 py-3 overflow-y-auto overflow-x-hidden">
        {NAV.map(item => (
          <button key={item.id} onClick={() => onNav(item.id)} title={collapsed ? item.label : undefined}
            className={cn('w-full flex items-center gap-3 px-4 py-2.5 text-sm font-medium transition-all',
              section === item.id ? 'text-white' : 'text-white/50 hover:text-white hover:bg-white/5')}>
            <div className="flex-shrink-0 p-1.5 rounded-lg transition-colors"
              style={section === item.id ? { background: RED } : {}}>
              {item.icon}
            </div>
            {!collapsed && <span className="whitespace-nowrap">{item.label}</span>}
          </button>
        ))}
      </nav>
      <div className="flex-shrink-0 p-3 border-t border-white/10 space-y-1">
        {/* WAHA status indicator */}
        {wahaOk !== null && wahaOk !== undefined && (
          <button onClick={ro ? undefined : onWaha} title="WhatsApp"
            className={cn('w-full flex items-center px-3 py-2 rounded-lg hover:bg-white/5', collapsed ? 'justify-center' : 'gap-2')}>
            <span className={cn('w-2 h-2 rounded-full flex-shrink-0', wahaOk ? 'bg-green-400' : 'bg-red-500 animate-pulse')} />
            {!collapsed && (
              <span className={cn('text-xs font-medium truncate', wahaOk ? 'text-green-400' : 'text-red-400')}>
                {wahaOk ? t('ui.waOn') : t('ui.waOff')}
              </span>
            )}
          </button>
        )}
        {!collapsed && mectx.me?.name && <p className="px-3 text-[11px] text-white/40 truncate">{t('ui.signedInAs', { name: mectx.me.name })}</p>}
        <div className={cn('flex items-center py-2 min-w-0', collapsed ? 'justify-center px-0' : 'justify-center px-1')}>
          <LangSwitcher collapsed={collapsed} />
        </div>
        <button onClick={onLogout} title={collapsed ? t(owner ? 'ui.backToGroups' : 'nav.logout') : undefined}
          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-white/50 hover:text-white hover:bg-white/10 text-sm">
          <LogOut size={16} className="flex-shrink-0" />
          {!collapsed && <span>{t(owner ? 'ui.backToGroups' : 'nav.logout')}</span>}
        </button>
      </div>
    </div>
  )
}

// ─── Avatar ─────────────────────────────────────────────────────────────────

function Avatar({ member, size = 40 }: { member: Member; size?: number }) {
  if (member.photo) {
    return (
      <div className="rounded-full overflow-hidden flex-shrink-0" style={{ width: size, height: size }}>
        <img src={`/uploads/${member.photo}`} alt={member.name}
          className="w-full h-full object-cover block" />
      </div>
    )
  }
  return (
    <div className="rounded-full flex items-center justify-center text-white font-bold flex-shrink-0"
      style={{ width: size, height: size, background: RED, fontSize: size * 0.35 }}>
      {member.name.charAt(0)}
    </div>
  )
}

// ─── Social Icons ────────────────────────────────────────────────────────────

function SocialIcons({ socials }: { socials: MemberSocial[] }) {
  const map: Record<string, { icon: React.ReactNode; color: string }> = {
    whatsapp:  { icon: <MessageCircle size={13} />, color: '#25D366' },
    instagram: { icon: <Instagram size={13} />,    color: '#E1306C' },
    linkedin:  { icon: <Linkedin size={13} />,     color: '#0A66C2' },
    facebook:  { icon: <Facebook size={13} />,     color: '#1877F2' },
    website:   { icon: <Globe size={13} />,          color: '#6B7280' },
    telegram:  { icon: <MessageSquare size={13} />, color: '#0088cc' },
  }
  return (
    <div className="flex gap-1">
      {socials.map(s => {
        const def = map[s.platform]
        if (!def) return null
        return (
          <a key={s.platform} href={s.url} target="_blank" rel="noopener noreferrer"
            className="p-1 rounded hover:opacity-80 transition-opacity"
            style={{ color: def.color }} title={s.platform}>
            {def.icon}
          </a>
        )
      })}
    </div>
  )
}

// ─── Date Picker ─────────────────────────────────────────────────────────────

const MONTH_NAMES = ['January','February','March','April','May','June',
                     'July','August','September','October','November','December']

function DatePickerInput({ value, onChange, placeholder = 'DD/MM/YY' }:
  { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [open, setOpen] = useState(false)
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth())
  const [viewYear, setViewYear] = useState(() => new Date().getFullYear())
  const ref = useRef<HTMLDivElement>(null)

  // Parse "DD/MM" or "DD/MM/YY" → { day, month0 } (month is 0-based)
  const parsed = value.match(/^(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?$/)
  const selDay   = parsed ? +parsed[1] : null
  const selMonth = parsed ? +parsed[2] - 1 : null

  const handleOpen = () => {
    if (selMonth !== null) setViewMonth(selMonth)
    setOpen(o => !o)
  }

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  const prevMonth = () => { if (viewMonth === 0) { setViewMonth(11); setViewYear(y => y-1) } else setViewMonth(m => m-1) }
  const nextMonth = () => { if (viewMonth === 11) { setViewMonth(0); setViewYear(y => y+1) } else setViewMonth(m => m+1) }

  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
  const offset = (new Date(viewYear, viewMonth, 1).getDay() + 6) % 7 // Monday=0

  const selectDay = (day: number) => {
    onChange(`${String(day).padStart(2,'0')}/${String(viewMonth+1).padStart(2,'0')}/${String(viewYear).slice(2)}`)
    setOpen(false)
  }

  const today = new Date()

  return (
    <div ref={ref} className="relative">
      <div onClick={handleOpen}
        className="flex items-center gap-2 border border-gray-200 rounded-xl px-3 py-2 text-sm cursor-pointer bg-white hover:border-gray-300 select-none min-w-[100px]">
        <Calendar size={13} className="text-gray-400 flex-shrink-0" />
        <span className={value ? 'text-gray-900' : 'text-gray-400'}>{value || placeholder}</span>
      </div>
      {open && (
        <div className="absolute top-full right-0 mt-1.5 z-50 bg-white rounded-2xl shadow-xl border border-gray-100 p-4 w-68">
          <div className="flex items-center justify-between mb-3">
            <button onClick={prevMonth} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500"><NavChevron dir="prev" size={15} /></button>
            <span className="text-sm font-semibold text-gray-800">{MONTH_NAMES[viewMonth]} {viewYear}</span>
            <button onClick={nextMonth} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500"><NavChevron dir="next" size={15} /></button>
          </div>
          <div className="grid grid-cols-7 mb-1">
            {['Mo','Tu','We','Th','Fr','Sa','Su'].map(d => (
              <div key={d} className="text-center text-[10px] font-medium text-gray-400 py-1">{d}</div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-0.5">
            {Array.from({ length: offset }, (_, i) => <div key={`e${i}`} />)}
            {Array.from({ length: daysInMonth }, (_, i) => {
              const day = i + 1
              const isSel   = selDay === day && selMonth === viewMonth
              const isToday = today.getDate() === day && today.getMonth() === viewMonth && today.getFullYear() === viewYear
              return (
                <button key={day} onClick={() => selectDay(day)}
                  className={cn('text-xs rounded-lg py-1.5 w-full transition-colors leading-none',
                    isSel   ? 'text-white font-semibold'
                    : isToday ? 'font-semibold text-gray-900 bg-gray-100'
                    :           'text-gray-600 hover:bg-gray-100')}
                  style={isSel ? { background: RED } : {}}>
                  {day}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Member Edit Modal ───────────────────────────────────────────────────────

function MemberModal({ member, positions, assigned, onClose, onSaved, readOnlyRole = false, phoneLocked = false }:
  { member: Member | null; positions: PositionDef[]; assigned: PositionAssignment[]; onClose: () => void; onSaved: (m: Member, wasNew?: boolean) => void; readOnlyRole?: boolean; phoneLocked?: boolean }) {
  const self = false   // task 18: the group-password role edits ANY card (phone included); positions, activity and history are the admins'
  const { t, i18n } = useTranslation()
  const [selPos, setSelPos] = useState<Record<number, { on: boolean; head: boolean }>>(() =>
    Object.fromEntries(assigned.map(a => [a.position_id, { on: true, head: !!a.is_head }])))
  const isNew = member === null
  const [form, setForm] = useState({
    name: member?.name ?? '',
    profession: member?.profession ?? '',
    profession_he: member?.profession_he ?? '',
    name_he: member?.name_he ?? '',
    phone: member?.phone ?? '',
    birthday: member?.birthday ?? '',
    active: member?.active ?? 1,
  })
  const [socials, setSocials] = useState<MemberSocial[]>([])
  const [addingPlatform, setAddingPlatform] = useState('whatsapp')
  const [addingUrl, setAddingUrl] = useState('')
  const [showAddSocial, setShowAddSocial] = useState(false)
  const [photoPreview, setPhotoPreview] = useState<string | null>(member?.photo ? `/uploads/${member.photo}` : null)
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const SOCIAL_PLATFORMS = [
    { id: 'whatsapp', label: 'WhatsApp' },
    { id: 'instagram', label: 'Instagram' },
    { id: 'linkedin', label: 'LinkedIn' },
    { id: 'facebook', label: 'Facebook' },
    { id: 'website', label: 'Website' },
    { id: 'telegram', label: 'Telegram' },
  ]

  useEffect(() => {
    if (!isNew && member) {
      api(`/api/members/${member.id}/socials`).then(r => r.json()).then(setSocials)
    }
  }, [member, isNew])

  const onPhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setPhotoFile(file)
    setPhotoPreview(URL.createObjectURL(file))
  }

  const save = async () => {
    setSaving(true)
    try {
      let savedMember: Member
      if (self) {   // a member changes only profession, birthday, socials and photo of his own card
        await api(`/api/members/${member!.id}/profile`, { method: 'PATCH', body: JSON.stringify({ profession: form.profession, profession_he: form.profession_he, birthday: form.birthday }) })
        savedMember = { ...member!, ...form, name: member!.name, name_he: member!.name_he, phone: member!.phone, active: member!.active }
      } else if (isNew) {
        const r = await api('/api/members', { method: 'POST', body: JSON.stringify(form) })
        const { id } = await r.json()
        savedMember = { id, ...form }
      } else {
        await api(`/api/members/${member!.id}`, { method: 'PUT', body: JSON.stringify(form) })
        savedMember = { ...member!, ...form }
      }

      // Upload photo if changed
      if (photoFile && savedMember.id) {
        const fd = new FormData()
        fd.append('photo', photoFile)
        const token = localStorage.getItem(TOKEN_KEY) || ''
        const pr = await fetch(`/api/members/${savedMember.id}/photo`, {
          method: 'POST', body: fd,
          headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(OWNER_PAGE && selectedGroupId ? { 'X-Group-Id': selectedGroupId } : {}) },
        })
        const pd = await pr.json()
        if (pd.url) savedMember.photo = pd.url.replace('/uploads/', '')
      }

      // Save socials
      await api(`/api/members/${savedMember.id}/socials`, {
        method: 'PUT',
        body: JSON.stringify({ socials }),
      })

      if (positions.length && !readOnlyRole) {
        await api(`/api/members/${savedMember.id}/positions`, {
          method: 'PUT',
          body: JSON.stringify({ positions: Object.entries(selPos).filter(([, v]) => v.on).map(([id, v]) => ({ position_id: Number(id), is_head: v.head ? 1 : 0 })) }),
        })
      }

      onSaved(savedMember, isNew)
    } finally {
      setSaving(false)
    }
  }

  const field = (key: keyof typeof form, label: string, placeholder = '') => (
    <div>
      <label className="text-xs font-medium text-gray-500 block mb-1">{label}</label>
      {key === 'active' ? (
        <label className="flex items-center gap-2 cursor-pointer">
          <div className={cn('w-10 h-6 rounded-full transition-colors relative', form.active ? 'bg-red-500' : 'bg-gray-200')}
            onClick={() => setForm(f => ({ ...f, active: f.active ? 0 : 1 }))}>
            <div className={cn('absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all', form.active ? 'left-4' : 'left-0.5')} />
          </div>
          <span className="text-sm text-gray-600">{form.active ? t('common.active') : t('common.inactive')}</span>
        </label>
      ) : (
        <input value={form[key] as string}
          onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
          placeholder={placeholder}
          disabled={(self && (key === 'name' || key === 'phone')) || (phoneLocked && key === 'phone')}
          {...(key === 'phone' || key === 'birthday' ? { dir: 'ltr' as const } : {})}
          className={cn('w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400', (key === 'phone' || key === 'birthday') && LTR_INPUT)} />
      )}
    </div>
  )

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      onClick={onClose}>
      <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
        className="bg-white rounded-2xl w-full max-w-lg shadow-xl max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}>
        <div className="p-6">
          <div className="flex items-center justify-between mb-5">
            <h3 className="font-semibold text-gray-900 text-lg">{isNew ? t('memberModal.newTitle') : t('memberModal.editTitle')}</h3>
            <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400"><X size={18} /></button>
          </div>

          {/* Photo */}
          <div className="flex items-center gap-4 mb-5">
            <div className="relative">
              {photoPreview
                ? <div className="w-16 h-16 rounded-full overflow-hidden flex-shrink-0"><img src={photoPreview} alt="" className="w-full h-full object-cover block" /></div>
                : <div className="w-16 h-16 rounded-full flex items-center justify-center text-white font-bold text-xl" style={{ background: RED }}>
                    {form.name.charAt(0) || '?'}
                  </div>
              }
              <button onClick={() => fileRef.current?.click()}
                className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-white border border-gray-200 flex items-center justify-center shadow-sm hover:bg-gray-50">
                <Camera size={12} className="text-gray-600" />
              </button>
            </div>
            <div>
              <p className="text-sm font-medium text-gray-700">{t('memberModal.profilePhoto')}</p>
              <button onClick={() => fileRef.current?.click()} className="text-xs text-red-500 hover:underline mt-0.5">
                {photoPreview ? t('memberModal.changePhoto') : t('memberModal.uploadPhoto')}
              </button>
            </div>
            <input ref={fileRef} type="file" accept="image/*" onChange={onPhotoChange} className="hidden" />
          </div>

          <div className="grid grid-cols-2 gap-3 mb-5">
            {field('name', t('memberModal.nameLabel'), t('memberModal.namePlaceholder'))}
            {field('profession', t('memberModal.professionLabel'), t('memberModal.professionPlaceholder'))}
            <div className="col-span-2">
              <label className="text-xs font-medium text-gray-500 block mb-1">{t('memberModal.nameHeLabel')}</label>
              <input
                value={form.name_he}
                onChange={e => setForm(f => ({ ...f, name_he: e.target.value }))}
                placeholder="שם בעברית..."
                disabled={self}
                dir="rtl"
                className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400"
              />
            </div>
            <div className="col-span-2">
              <label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.professionHe')}</label>
              <input
                value={form.profession_he}
                onChange={e => setForm(f => ({ ...f, profession_he: e.target.value }))}
                placeholder="מקצוע..."
                dir="rtl"
                className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400"
              />
            </div>
            {field('phone', t('memberModal.phoneLabel'), t('memberModal.phonePlaceholder'))}
            {field('birthday', t('memberModal.birthdayLabel'), t('memberModal.birthdayPlaceholder'))}
          </div>

          {positions.length > 0 && !readOnlyRole && (
            <div className="border-t border-gray-100 pt-4 mb-5">
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">{t('ui.positions')}</p>
              <div className="space-y-2">
                {positions.map(p => {
                  const st = selPos[p.id] || { on: false, head: false }
                  return (
                    <div key={p.id} className="flex items-center gap-3 flex-wrap">
                      <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer min-w-[10rem]">
                        <input type="checkbox" checked={st.on}
                          onChange={e => setSelPos(m => ({ ...m, [p.id]: { on: e.target.checked, head: e.target.checked ? st.head : false } }))} />
                        {positionName(p, i18n.language)}
                      </label>
                      {st.on && (
                        <label className="flex items-center gap-1.5 text-xs text-gray-500 cursor-pointer">
                          <input type="checkbox" checked={st.head}
                            onChange={e => setSelPos(m => ({ ...m, [p.id]: { on: true, head: e.target.checked } }))} />
                          {t('ui.teamHead')}
                        </label>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          <div className="border-t border-gray-100 pt-4 mb-5">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs font-semibold text-gray-400 uppercase tracking-wider">{t('memberModal.socialLinks')}</p>
              {!showAddSocial && (
                <button onClick={() => setShowAddSocial(true)}
                  className="text-xs text-red-500 hover:underline flex items-center gap-1">
                  <Plus size={12} /> {t('memberModal.addSocial')}
                </button>
              )}
            </div>
            {socials.length === 0 && !showAddSocial && (
              <p className="text-xs text-gray-400">{t('memberModal.noSocials')}</p>
            )}
            <div className="space-y-2">
              {socials.map((s, i) => (
                <div key={i} className="flex items-center gap-2">
                  <span className="text-xs text-gray-500 capitalize w-20 flex-shrink-0">{s.platform}</span>
                  <input value={s.url}
                    onChange={e => setSocials(ss => ss.map((x, j) => j === i ? { ...x, url: e.target.value } : x))}
                    dir="ltr"
                    className={cn('flex-1 border border-gray-200 rounded-xl px-3 py-1.5 text-sm focus:outline-none focus:border-red-400', LTR_INPUT)} />
                  <button onClick={() => setSocials(ss => ss.filter((_, j) => j !== i))}
                    className="p-1.5 rounded-lg hover:bg-red-50 text-gray-400 hover:text-red-500 flex-shrink-0">
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
            {showAddSocial && (
              <div className="flex items-center gap-2 mt-2">
                <select value={addingPlatform} onChange={e => setAddingPlatform(e.target.value)}
                  className="w-28 border border-gray-200 rounded-xl px-2 py-1.5 text-sm focus:outline-none focus:border-red-400 flex-shrink-0">
                  {SOCIAL_PLATFORMS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
                <input value={addingUrl} onChange={e => setAddingUrl(e.target.value)}
                  placeholder={t('memberModal.urlPlaceholder')} dir="ltr"
                  className={cn('flex-1 border border-gray-200 rounded-xl px-3 py-1.5 text-sm focus:outline-none focus:border-red-400', LTR_INPUT)} />
                <button onClick={() => {
                  if (addingUrl.trim()) {
                    setSocials(ss => [...ss, { platform: addingPlatform, url: addingUrl.trim() }])
                    setAddingUrl('')
                  }
                  setShowAddSocial(false)
                }} className="p-1.5 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 flex-shrink-0">
                  <Check size={14} />
                </button>
                <button onClick={() => { setShowAddSocial(false); setAddingUrl('') }}
                  className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 flex-shrink-0">
                  <X size={14} />
                </button>
              </div>
            )}
          </div>

          {!isNew && member && !readOnlyRole && <ChangeHistory memberId={member.id} />}

          <div className="flex gap-2 mt-3">
            <button onClick={save} disabled={saving || !form.name}
              className="flex-1 py-2.5 rounded-xl text-white text-sm font-medium disabled:opacity-50"
              style={{ background: RED }}>
              {saving ? t('common.saving') : t('common.save')}
            </button>
            <button onClick={onClose} className="px-5 py-2.5 rounded-xl bg-gray-100 text-gray-700 text-sm font-medium">
              {t('common.cancel')}
            </button>
          </div>
          {self && (
            <button onClick={() => { localStorage.removeItem(TOKEN_KEY); window.location.replace('/login') }}
              className="mt-3 w-full text-xs text-gray-400 hover:text-gray-600 flex items-center justify-center gap-1.5">
              <LogOut size={13} /> {t('nav.logout')}
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  )
}

// ─── Invite Guest Modal ──────────────────────────────────────────────────────

function InviteModal({ members, defaultMember, nextMeeting, onClose }:
  { members: Member[]; defaultMember?: Member; nextMeeting: string; onClose: () => void }) {
  const { t } = useTranslation()
  const [selectedId, setSelectedId] = useState<number>(defaultMember?.id ?? 0) // 0 = not chosen yet
  const [date, setDate] = useState(nextMeeting)
  const [type, setType] = useState<'guest' | 'substitute'>('guest')
  const [phone, setPhone] = useState('')
  const [presenter, setPresenter] = useState<Presentation | null>(null)

  useEffect(() => {
    if (!date) { setPresenter(null); return }
    const encoded = date.replace(/\//g, '-')
    api(`/api/presentations/${encoded}`)
      .then(r => r.json())
      .then(p => setPresenter(p?.member_name ? p : null))
      .catch(() => setPresenter(null))
  }, [date])

  const member = members.find(m => m.id === selectedId)
  const encoded = member ? String(member.id) : ''
  const phoneDigits = phone.replace(/\D/g, '').replace(/^0/, '972')
  const link = member
    ? `${window.location.origin}/guest?ref=${encoded}&date=${date}&type=${type === 'substitute' ? 'sub' : 'guest'}${phoneDigits ? `&phone=${phoneDigits}` : ''}`
    : ''
  const text = `Для регистрации перейдите, пожалуйста, по ссылке ниже и укажите имя и фамилию, а также название бизнеса, как вы хотели бы, чтобы вас представили на русском языке.\nПосле регистрации вы получите ссылку на оплату и ссылку для навигатора. Регистрация позволит заранее подготовить для вас бейдж, правильно представить вас на встрече, а после встречи — получить контакты всех участников группы.\n\n${link}\n\nБудем рады видеть вас на встрече!`
  const copy = () => link && navigator.clipboard.writeText(text)
  const wa = () => {
    if (!link) return
    const url = phoneDigits
      ? `https://wa.me/${phoneDigits}?text=${encodeURIComponent(text)}`
      : `https://wa.me/?text=${encodeURIComponent(text)}`
    window.open(url, '_blank')
  }

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
        className="bg-white rounded-2xl p-6 max-w-sm w-full shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-gray-900">{t('invite.title')}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400"><X size={16} /></button>
        </div>

        <div className="space-y-3 mb-4">
          <div>
            <label className="text-xs font-medium text-gray-500 block mb-1">{t('invite.memberLabel')}</label>
            <select value={selectedId || ''} onChange={e => setSelectedId(+e.target.value)}
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400">
              <option value="" disabled hidden>{t('ui.chooseMember')}</option>
              {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-gray-500 block mb-1">{t('invite.meetingDateLabel')}</label>
            <input value={date} onChange={e => setDate(e.target.value)} placeholder={t('invite.meetingDatePlaceholder')}
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400" />
          </div>
          <div>
            <label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.phoneOptional')} <span className="font-normal text-gray-400">{t('ui.optional')}</span></label>
            <input value={phone} onChange={e => setPhone(e.target.value)} placeholder="+972 050 000 0000" dir="ltr"
              className={cn('w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400', LTR_INPUT)} />
          </div>
        </div>

        <div className="flex gap-2 mb-4">
          {(['guest', 'substitute'] as const).map(gtype => (
            <button key={gtype} onClick={() => setType(gtype)}
              className={cn('flex-1 py-2 rounded-xl text-sm font-medium', type === gtype ? 'text-white' : 'bg-gray-100 text-gray-600')}
              style={type === gtype ? { background: RED } : {}}>
              {gtype === 'guest' ? t('invite.guest') : t('invite.substitute')}
            </button>
          ))}
        </div>
        {link && <div dir="ltr" className="bg-gray-50 rounded-xl p-3 text-xs text-gray-600 break-all mb-3 rtl:text-right">{link}</div>}
        {link && presenter?.member_name && (
          <div className="text-xs text-gray-600 mb-3 bg-red-50 rounded-lg px-3 py-2">
            🎤 {t('ui.presenterLine')}: <span className="font-semibold text-gray-800">{presenter.member_name}</span>
          </div>
        )}
        <div className="flex gap-2">
          <button onClick={copy} disabled={!link} className="flex-1 py-2.5 rounded-xl bg-gray-100 text-gray-700 text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed">{t('invite.copy')}</button>
          <button onClick={wa} disabled={!link} className="flex-1 py-2.5 rounded-xl text-white text-sm font-medium disabled:opacity-40 disabled:cursor-not-allowed disabled:grayscale" style={{ background: '#25D366' }}>{t('invite.whatsapp')}</button>
        </div>
      </motion.div>
    </motion.div>
  )
}

// ─── Birthday mini-card (used in dashboard + members) ───────────────────────

function BirthdayRow({ member }: { member: Member & { daysUntil: number } }) {
  const ro = useRO()
  const { t } = useTranslation()
  const groupName = useGroupName()
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const wish = async () => {
    setSending(true)
    try { await api(`/api/members/${member.id}/wish-birthday`, { method: 'POST' }); setSent(true) }
    finally { setSending(false) }
  }
  const phone = member.phone ? waPhone(member.phone) : ''
  return (
    <div className="flex items-center gap-3 py-2 border-b border-gray-50 last:border-0">
      <Avatar member={member} size={36} />
      <div className="flex-1 min-w-0">
        <p className="font-medium text-sm text-gray-900 truncate">{member.name}</p>
        <p className="text-xs text-gray-400">{member.birthday} · <span className={cn(member.daysUntil === 0 ? 'text-amber-500 font-medium' : member.daysUntil < 0 ? 'text-gray-400' : 'text-gray-400')}>
          {member.daysUntil === 0 ? t('dashboard.today') : member.daysUntil < 0 ? t('ui.daysAgo', { n: Math.abs(member.daysUntil) }) : t('dashboard.inDays', { n: member.daysUntil })}
        </span></p>
      </div>
      {phone && (
        <a href={`https://wa.me/${phone}?text=${encodeURIComponent(`🎂 Happy Birthday, ${member.name.split(' ')[0]}!\n\nThe entire ${groupName} group congratulates you! 🎉`)}`}
          target="_blank" rel="noopener noreferrer"
          className="p-1.5 rounded-lg bg-green-100 text-green-600 hover:bg-green-200 flex-shrink-0" title="Congratulate in WA">
          <MessageCircle size={14} />
        </a>
      )}
      {!ro && <button onClick={wish} disabled={sending || sent || !phone}
        className="p-1.5 rounded-lg bg-gray-100 text-gray-500 hover:bg-amber-50 hover:text-amber-600 disabled:opacity-40 flex-shrink-0" title="Auto-send">
        {sent ? <Check size={14} className="text-green-500" /> : sending ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
      </button>}
    </div>
  )
}

// ─── Date helpers ────────────────────────────────────────────────────────────

function shiftDDMM(ddmm: string, days: number): string {
  const parts = ddmm.split('/')
  if (parts.length < 2) return ddmm
  const [d, m] = parts.map(Number)
  // Parse year: if YY provided use it, otherwise current year
  const yyRaw = parts[2]
  const year = yyRaw
    ? (Number(yyRaw) < 100 ? 2000 + Number(yyRaw) : Number(yyRaw))
    : new Date().getFullYear()
  const date = new Date(year, m - 1, d)
  date.setDate(date.getDate() + days)
  const yy = String(date.getFullYear()).slice(2)
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${yy}`
}

// ─── Dashboard ──────────────────────────────────────────────────────────────

function Dashboard({ onInvite, onNavigate, nextMeeting, onNextMeetingChange }: {
  onInvite: () => void
  onNavigate: (tab: Section) => void
  nextMeeting: string
  onNextMeetingChange: (date: string) => void
}) {
  const useRO_dash = useRO()
  const { t } = useTranslation()
  const [stats, setStats] = useState<GuestStat[]>([])
  const [votingStatus, setVotingStatus] = useState<VotingStatus | null>(null)
  const [results, setResults] = useState<VoteResult[]>([])
  const [guestCount, setGuestCount] = useState({ count: 0, date: '' })
  const [recentGuests, setRecentGuests] = useState<Guest[]>([])
  const [birthdays, setBirthdays] = useState<(Member & { daysUntil: number })[]>([])
  const [memberCount, setMemberCount] = useState(0)
  const [gvTotal, setGvTotal] = useState(0)
  const [gv1on1, setGv1on1] = useState(0)
  const [loading, setLoading] = useState(false)
  const [savingMeeting, setSavingMeeting] = useState(false)
  const [scheduleAuto, setScheduleAuto] = useState(false)

  const saveMeeting = async (date: string) => {
    setSavingMeeting(true)
    try {
      const r = await api('/api/settings/next-meeting', { method: 'PATCH', body: JSON.stringify({ date }) })
      if (r.ok) onNextMeetingChange(date)
    } finally { setSavingMeeting(false) }
  }

  useEffect(() => {
    Promise.all([
      api('/api/guests/stats').then(r => r.json()),
      api('/api/voting/status').then(r => r.json()),
      api('/api/voting/results').then(r => r.json()),
      api('/api/guests/active-count').then(r => r.json()),
      api('/api/birthdays/upcoming?around=auto').then(r => r.json()),
      api('/api/members?active=true').then(r => r.json()),
      api('/api/group-value/totals?period=all').then(r => r.json()),
      api('/api/settings').then(r => r.json()),
      api('/api/settings/next-meeting').then(r => r.json()),
    ]).then(([s, vs, vr, gc, b, m, gv, cfg, nm]) => {
      setScheduleAuto(!!nm.auto)
      setStats(s)
      setVotingStatus(vs)
      setResults((vr as {date:string,results:VoteResult[]}[]).find(x => x.date === vs.meetingDate)?.results ?? vr[0]?.results ?? [])
      setGuestCount(gc)
      setBirthdays(b)
      setMemberCount(m.length)
      setGvTotal(gv?.total_amount || 0)
      setGv1on1(gv?.total_1on1 || 0)
      if (gc.date) api(`/api/guests?date=${gc.date}`).then(r => r.json()).then(g => setRecentGuests(g.slice(0, 5)))
    })
  }, [])

  const openVoting = async () => {
    setLoading(true)
    await api('/api/voting/open', { method: 'POST' })
    const [vs, vr] = await Promise.all([
      api('/api/voting/status').then(r => r.json()),
      api('/api/voting/results').then(r => r.json()),
    ])
    setVotingStatus(vs); setResults((vr as {date:string,results:VoteResult[]}[]).find(x => x.date === vs.meetingDate)?.results ?? vr[0]?.results ?? [])
    setLoading(false)
  }

  const closeVoting = async () => {
    setLoading(true)
    await api('/api/voting/close', { method: 'POST' })
    if (results[0]) confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 } })
    const [vs, vr] = await Promise.all([
      api('/api/voting/status').then(r => r.json()),
      api('/api/voting/results').then(r => r.json()),
    ])
    setVotingStatus(vs); setResults((vr as {date:string,results:VoteResult[]}[]).find(x => x.date === vs.meetingDate)?.results ?? vr[0]?.results ?? [])
    setLoading(false)
  }

  const chartData = [...stats].map(s => ({
    name: s.date.slice(0, 5), Guests: s.total, Paid: s.paid,
  }))

  const maxVotes = results[0]?.votes || 1

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
        <button onClick={onInvite}
          className="px-4 py-2 rounded-xl text-white text-sm font-semibold flex items-center gap-2"
          style={{ background: RED }}>
          <Plus size={15} /> {t('dashboard.inviteGuest')}
        </button>
      </div>

      {/* Next Meeting Management */}
      <div className="bg-white rounded-2xl px-5 py-3.5 shadow-sm flex items-center gap-3 flex-wrap">
        <span className="text-sm font-medium text-gray-600 flex items-center gap-1.5">
          <Calendar size={14} className="text-gray-400" />
          {t('ui.nextMeeting')}
        </span>
        {scheduleAuto ? (
          <span className="text-sm font-bold text-gray-900 px-3 py-1.5 border border-gray-200 rounded-xl" title={t('ui.scheduleAutoHint')}>
            {nextMeeting ? nextMeeting.split('/').slice(0,2).join('/') : '—'}
          </span>
        ) : (
          <>
            <div className="flex items-center gap-0.5 border border-gray-200 rounded-xl overflow-hidden">
              {!useRO_dash && <button onClick={() => nextMeeting && saveMeeting(shiftDDMM(nextMeeting, -7))}
                disabled={savingMeeting || !nextMeeting}
                className="px-2 py-1.5 hover:bg-gray-50 text-gray-500 disabled:opacity-30 transition-colors">
                <NavChevron dir="prev" size={16} />
              </button>}
              <span className="text-sm font-bold text-gray-900 min-w-[56px] text-center px-1">
                {nextMeeting ? nextMeeting.split('/').slice(0,2).join('/') : '—'}
              </span>
              {!useRO_dash && <button onClick={() => nextMeeting && saveMeeting(shiftDDMM(nextMeeting, 7))}
                disabled={savingMeeting || !nextMeeting}
                className="px-2 py-1.5 hover:bg-gray-50 text-gray-500 disabled:opacity-30 transition-colors">
                <NavChevron dir="next" size={16} />
              </button>}
            </div>
            {!useRO_dash && <button onClick={() => onNavigate('group-settings')}
              className="text-xs text-red-500 hover:underline">{t('ui.setMeetingDay')}</button>}
          </>
        )}
        {savingMeeting && <Loader2 size={14} className="animate-spin text-gray-400" />}
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {([
          { label: t('dashboard.members'),    value: memberCount,                         icon: <UserCheck size={18} />,    color: 'bg-blue-50 text-blue-600',     to: 'members' },
          { label: t('dashboard.guests'),     value: guestCount.count,                    icon: <Users size={18} />,        color: 'bg-purple-50 text-purple-600', to: 'guests' },
          { label: 'Group Value',             value: `₪${gvTotal.toLocaleString()}`,      icon: <DollarSign size={18} />,   color: 'bg-green-50 text-green-600',   to: 'group-value' },
          { label: t('groupValue.oneOnOne'),          value: gv1on1.toLocaleString(),             icon: <Handshake size={18} />,    color: 'bg-amber-50 text-amber-600',   to: 'group-value' },
        ] as { label: string; value: string | number; icon: React.ReactNode; color: string; to: Section }[]).map(c => (
          <button key={c.label} type="button" onClick={() => onNavigate(c.to)}
            className="bg-white rounded-2xl p-5 shadow-sm text-start cursor-pointer transition-shadow hover:shadow-md hover:ring-1 hover:ring-gray-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400">
            <div className={cn('inline-flex p-2.5 rounded-xl mb-2', c.color)}>{c.icon}</div>
            <p className="text-2xl font-bold text-gray-900">{c.value}</p>
            <p className="text-xs text-gray-500 mt-0.5">{c.label}</p>
          </button>
        ))}
      </div>

      {/* Row 2: Guests + Birthdays */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Recent guests */}
        <div className="bg-white rounded-2xl p-5 shadow-sm">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-semibold text-gray-800">
              {t('dashboard.latestGuests')} · <span className="text-gray-400 font-normal text-sm">{guestCount.date}</span>
            </h2>
            <span className="text-sm font-medium text-gray-900">{guestCount.count} {t('dashboard.total')}</span>
          </div>
          {recentGuests.length === 0 ? (
            <p className="text-sm text-gray-400 py-4 text-center">{t('dashboard.noGuests')}</p>
          ) : (
            <table className="w-full text-sm">
              <tbody>
                {recentGuests.map(g => (
                  <tr key={g.id} className="border-b border-gray-50 last:border-0">
                    <td className="py-2 font-medium text-gray-800">{g.name}</td>
                    <td className="py-2 text-gray-400 text-xs">{g.specialty}</td>
                    <td className="py-2 text-right">
                      {g.paid
                        ? <span className="text-green-500 text-xs font-medium">{t('dashboard.paid')}</span>
                        : <span className="text-gray-300 text-xs">{t('dashboard.unpaid')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {/* chart */}
          {chartData.length > 0 && (
            <div className="mt-4">
              <p className="text-xs text-gray-400 mb-2">{t('dashboard.lastMeetings')}</p>
              <ResponsiveContainer width="100%" height={90}>
                <BarChart data={chartData} barSize={10}>
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                  <Tooltip />
                  <Bar dataKey="Guests" fill="#e5e7eb" radius={[3,3,0,0]} />
                  <Bar dataKey="Paid" fill={RED} radius={[3,3,0,0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Birthdays */}
        <div className="bg-white rounded-2xl p-5 shadow-sm">
          <h2 className="font-semibold text-gray-800 mb-3">{t('dashboard.upcomingBirthdays')}</h2>
          {birthdays.length === 0
            ? <p className="text-sm text-gray-400 py-4 text-center">{t('dashboard.noUpcomingBirthdays')}</p>
            : <div>{birthdays.map(m => <BirthdayRow key={m.id} member={m} />)}</div>
          }
        </div>
      </div>

      {/* Row 3: Voting */}
      <div className="bg-white rounded-2xl p-5 shadow-sm">
        <div className="flex items-center gap-4 flex-wrap">
          <h2 className="font-semibold text-gray-800">{t('dashboard.voting')}</h2>
          {votingStatus && (
            <div className={cn('flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold',
              votingStatus.open ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-500')}>
              <div className={cn('w-2 h-2 rounded-full', votingStatus.open ? 'bg-green-500 animate-pulse' : 'bg-gray-400')} />
              {votingStatus.open ? t('dashboard.open') : t('dashboard.closed')} · {votingStatus.voteCount}/{votingStatus.expected}
            </div>
          )}
          {!useRO_dash && <div className="ml-auto flex gap-2">
            {!votingStatus?.open
              ? <button onClick={openVoting} disabled={loading}
                  className="px-4 py-2 rounded-xl text-white text-sm font-medium disabled:opacity-50"
                  style={{ background: RED }}>
                  {loading ? <Loader2 size={14} className="animate-spin" /> : t('dashboard.openVoting')}
                </button>
              : <button onClick={closeVoting} disabled={loading}
                  className="px-4 py-2 rounded-xl bg-gray-800 text-white text-sm font-medium disabled:opacity-50">
                  {loading ? <Loader2 size={14} className="animate-spin" /> : t('dashboard.closeVoting')}
                </button>
            }
          </div>}
        </div>
        {results.length > 0 && (
          <div className="mt-4 flex gap-3 flex-wrap">
            {results.slice(0, 3).map((r, i) => (
              <div key={r.candidateId} className={cn('flex-1 min-w-24 rounded-xl p-3 text-center',
                i === 0 ? 'bg-amber-50' : 'bg-gray-50')}>
                <p className="text-xs text-gray-400 mb-0.5">{i === 0 ? '🏆' : `#${i+1}`}</p>
                <p className="text-sm font-semibold text-gray-800 truncate">{r.candidateName}</p>
                <p className="text-xs font-bold mt-0.5" style={i === 0 ? { color: '#D97706' } : { color: '#6B7280' }}>{r.votes} {t('dashboard.votes')}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Guests Section ──────────────────────────────────────────────────────────

function GuestsSection() {
  const ro = useRO()
  const { t } = useTranslation()
  const [meetings, setMeetings] = useState<string[]>([])
  const [selectedDate, setSelectedDate] = useState('')
  const [guests, setGuests] = useState<Guest[]>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [nextMeeting, setNextMeeting] = useState('')
  const [sendingCatalog, setSendingCatalog] = useState(false)
  const [sendingConfirmations, setSendingConfirmations] = useState(false)
  const [confirmationSentFor, setConfirmationSentFor] = useState('')
  const [toastMsg, setToastMsg] = useState('')
  const [showAddDate, setShowAddDate] = useState(false)
  const [addDateVal, setAddDateVal] = useState('')
  const [editingSpecialty, setEditingSpecialty] = useState<string | null>(null)
  const [specialtyDraft, setSpecialtyDraft] = useState('')
  const [deleteConfirm, setDeleteConfirm] = useState<Guest | null>(null)
  const [editGuest, setEditGuest] = useState<Guest | null>(null)
  const applyEdit = (id: string, p: GuestPatch, affected: { id: string; visitsAll?: number; visits12m?: number }[]) => {
    const by = new Map(affected.map(a => [a.id, a]))
    mutateGuests(gs => gs.map(g => g.id === id ? { ...g, ...p } : by.has(g.id) ? { ...g, visitsAll: by.get(g.id)!.visitsAll, visits12m: by.get(g.id)!.visits12m } : g))
  }
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [allGuests, setAllGuests] = useState<Guest[] | null>(null)

  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(id)
  }, [search])

  const searchMode = debouncedSearch.length >= 2

  useEffect(() => {
    if (!searchMode) { setAllGuests(null); return }
    if (allGuests !== null) return
    let cancelled = false
    setLoading(true)
    api('/api/guests').then(r => r.json()).then(g => { if (!cancelled) { setAllGuests(g); setLoading(false) } })
      .catch(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [searchMode, allGuests])

  useEffect(() => {
    Promise.all([
      api('/api/meetings').then(r => r.json()),
      api('/api/settings/next-meeting').then(r => r.json()),
      api('/api/settings').then(r => r.json()),
    ]).then(([m, s, cfg]) => {
      // Sort oldest-first: ‹=i-1=older, ›=i+1=newer, default=last=newest
      const sorted = [...m].sort((a, b) => parseDateStr(a) - parseDateStr(b))
      setMeetings(sorted); setNextMeeting(s.date || '')
      setConfirmationSentFor(cfg.confirmation_sent_for || '')
      const def = pickDefaultMeeting(sorted, s.date || '')
      if (def) setSelectedDate(def)
    })
  }, [])

  useEffect(() => {
    if (!selectedDate) return
    setLoading(true)
    api(`/api/guests?date=${selectedDate}`).then(r => r.json()).then(g => { setGuests(g); setLoading(false) })
  }, [selectedDate])

  const normPhone = (v: string) => {
    const d = (v || '').replace(/\D/g, '')
    return d.startsWith('972') ? '0' + d.slice(3) : d
  }
  const matchesQuery = (g: Guest, q: string) => {
    const ql = q.toLowerCase()
    if (`${g.name} ${g.specialty} ${g.invitedBy} ${g.email} ${g.phone}`.toLowerCase().includes(ql)) return true
    if (!/^[\d\s\-+()]+$/.test(q)) return false
    const qd = normPhone(q)
    return qd.length > 0 && normPhone(g.phone).includes(qd)
  }

  const query = search.trim()
  const source = searchMode ? (allGuests ?? []) : guests
  const filtered = (query ? source.filter(g => matchesQuery(g, searchMode ? debouncedSearch : query)) : source)
  const shown = searchMode
    ? [...filtered].sort((a, b) => parseDateStr(b.meetingDate) - parseDateStr(a.meetingDate))
    : filtered

  const mutateGuests = (fn: (gs: Guest[]) => Guest[]) => {
    setGuests(fn)
    setAllGuests(a => (a ? fn(a) : a))
  }

  const isMobile = useIsMobile()

  const reviewBadges = (g: Guest) => (
    <>
      {g.source === 'bni_email' && (
        <span className="ml-2 align-middle text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-blue-50 text-blue-600">{t('ui.fromLetter')}</span>
      )}
      {g.needs_review === 1 && (
        <span className="ml-1 align-middle text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-600">{t('ui.toCheck')}</span>
      )}
    </>
  )

  const visitsCell = (g: Guest) => g.visitsAll === undefined || g.visits12m === undefined
    ? '—'
    : `${g.visits12m} (${g.visitsAll})`

  const typeBadge = (g: Guest) => g.guest_type === 'sub'
    ? <span className="inline-block whitespace-nowrap text-xs font-medium px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">{t('ui.substitute')}</span>
    : <span className="inline-block whitespace-nowrap text-xs font-medium px-2 py-0.5 rounded-full bg-sky-100 text-sky-700">{t('ui.guestType')}</span>

  const confirmBadge = (g: Guest) => {
    const when = g.confirmed_at ? new Date(g.confirmed_at).toLocaleString('ru-RU', { timeZone: 'Asia/Jerusalem' }) : undefined
    if (g.confirmed === 1) return <span title={when} className="text-xs font-medium text-green-600 whitespace-nowrap">✅ {t('ui.confirmedYes')}</span>
    if (g.confirmed === -1) return <span title={when} className="text-xs font-medium text-red-500 whitespace-nowrap">❌ {t('ui.declined')}</span>
    return <span className="text-xs text-gray-400 whitespace-nowrap">⏳ {t('ui.confirmedNo')}</span>
  }

  const waButton = (g: Guest, extra: string) => ro ? (
    <span className={cn('px-2 py-1 rounded-full text-xs font-medium', extra, g.wa_enabled ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500')}>
      {g.wa_enabled ? t('guests.waOn') : t('guests.waOff')}
    </span>
  ) : (
    <button onClick={() => toggleWa(g.id)}
      className={cn('px-2 py-1 rounded-full text-xs font-medium', extra, g.wa_enabled ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500')}>
      {g.wa_enabled ? t('guests.waOn') : t('guests.waOff')}
    </button>
  )

  const payCell = (g: Guest, extra: string) => g.paid
    ? <span className="flex items-center gap-1 text-green-600 text-xs font-medium"><CheckCircle2 size={13} /> {t('guests.paidLabel')}</span>
    : ro ? <span className="text-xs text-gray-300">—</span>
    : <button onClick={() => markPaid(g.id)} title={t('guests.markPaid')}
        className={cn('text-xs rounded-lg bg-red-50 text-red-600 hover:bg-red-100 font-medium', extra)} style={{ padding: '4px 8px' }}>₪</button>

  const specialtyCell = (g: Guest) => ro ? <span>{g.specialty || <span className="text-gray-300 italic">—</span>}</span> : editingSpecialty === g.id ? (
    <div className="flex items-center gap-1">
      <input
        autoFocus
        value={specialtyDraft}
        onChange={e => setSpecialtyDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') saveSpecialty(g.id); if (e.key === 'Escape') setEditingSpecialty(null) }}
        className="border border-gray-300 rounded px-2 py-0.5 text-sm w-40 max-w-full focus:outline-none focus:border-blue-400"
      />
      <button onClick={() => saveSpecialty(g.id)} className="text-green-600 hover:text-green-700 text-xs font-medium px-1">✓</button>
      <button onClick={() => setEditingSpecialty(null)} className="text-gray-400 hover:text-gray-600 text-xs px-1">✕</button>
    </div>
  ) : (
    <span
      onClick={() => { setEditingSpecialty(g.id); setSpecialtyDraft(g.specialty || '') }}
      className="cursor-pointer hover:text-blue-600 hover:underline"
      title={t('ui.clickToEdit')}
    >
      {g.specialty || <span className="text-gray-300 italic">—</span>}
    </span>
  )

  const markPaid = async (id: string) => {
    await api(`/api/guests/${id}/paid`, { method: 'PUT' })
    mutateGuests(gs => gs.map(g => g.id === id ? { ...g, paid: 1 } : g))
  }

  const toggleWa = async (id: string) => {
    const r = await api(`/api/guests/${id}/wa-toggle`, { method: 'PATCH' })
    const { wa_enabled } = await r.json()
    mutateGuests(gs => gs.map(g => g.id === id ? { ...g, wa_enabled } : g))
  }

  const saveSpecialty = async (id: string) => {
    await api(`/api/guests/${id}`, { method: 'PATCH', body: JSON.stringify({ specialty: specialtyDraft }) })
    mutateGuests(gs => gs.map(g => g.id === id ? { ...g, specialty: specialtyDraft } : g))
    setEditingSpecialty(null)
  }

  const deleteGuest = async (id: string) => {
    await api(`/api/guests/${id}`, { method: 'DELETE' })
    mutateGuests(gs => gs.filter(g => g.id !== id))
    setAllGuests(null)
    setDeleteConfirm(null)
  }

  const statGuests = searchMode ? shown : guests
  const paid      = statGuests.filter(g => g.paid).length
  const confirmed = statGuests.filter(g => g.confirmed).length

  const sendCatalog = async () => {
    if (!selectedDate || sendingCatalog) return
    setSendingCatalog(true)
    try {
      const r = await api('/api/whatsapp/send-catalog', { method: 'POST', body: JSON.stringify({ meeting_date: selectedDate }) })
      const { sent } = await r.json()
      setToastMsg(t('guests.catalogSent', { n: sent }))
      setTimeout(() => setToastMsg(''), 4000)
    } finally {
      setSendingCatalog(false)
    }
  }

  const sendConfirmations = async () => {
    if (!selectedDate || sendingConfirmations) return
    setSendingConfirmations(true)
    try {
      const r = await api('/api/whatsapp/send-confirmations', { method: 'POST', body: JSON.stringify({ meeting_date: selectedDate }) })
      const { sent } = await r.json()
      setConfirmationSentFor(selectedDate)
      setToastMsg(t('ui.confirmationsSent', { n: sent }))
      setTimeout(() => setToastMsg(''), 4000)
    } finally { setSendingConfirmations(false) }
  }

  return (
    <div className="space-y-5">
      {toastMsg && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-gray-900 text-white px-5 py-3 rounded-xl text-sm shadow-lg z-50 whitespace-nowrap">
          {toastMsg}
        </div>
      )}
      {editGuest && <GuestEditModal api={api} guest={editGuest} onClose={() => setEditGuest(null)} onSaved={applyEdit} />}
      {deleteConfirm && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl p-6 shadow-xl max-w-sm w-full">
            <p className="text-sm text-gray-800 mb-4">{t('ui.deleteGuestQ', { name: deleteConfirm.name })}</p>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setDeleteConfirm(null)}
                className="px-4 py-2 rounded-xl text-sm bg-gray-100 text-gray-700 hover:bg-gray-200">{t('common.cancel')}</button>
              <button onClick={() => deleteGuest(deleteConfirm.id)}
                className="px-4 py-2 rounded-xl text-sm bg-red-600 text-white hover:bg-red-700 font-medium">{t('common.delete')}</button>
            </div>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-gray-900">{t('guests.title')}</h1>
        <div className="flex flex-wrap gap-2">
          {!ro && <button onClick={sendConfirmations} disabled={sendingConfirmations || !selectedDate || searchMode}
            className="text-xs px-3 py-2 rounded-xl border border-blue-200 bg-white text-blue-600 hover:border-blue-300 flex items-center gap-1.5 disabled:opacity-50">
            {sendingConfirmations ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
            {t('ui.sendConfirmations')}
          </button>}
          {!ro && <button onClick={sendCatalog} disabled={sendingCatalog || !selectedDate || searchMode}
            className="text-xs px-3 py-2 rounded-xl border border-green-200 bg-white text-green-600 hover:border-green-300 flex items-center gap-1.5 disabled:opacity-50">
            {sendingCatalog ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
            {t('guests.sendCatalog')}
          </button>}
          <button onClick={() => downloadFile('/api/pdf/list', 'guest-list.pdf')} className="text-xs px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-600 hover:border-gray-300 flex items-center gap-1.5">
            <Download size={13} /> {t('guests.exportPdfList')}
          </button>
          <button onClick={() => downloadFile('/api/pdf/badges', 'badges.pdf')} className="text-xs px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-600 hover:border-gray-300 flex items-center gap-1.5">
            <Download size={13} /> {t('guests.exportPdfBadges')}
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-3 flex-wrap">
        {/* Arrow navigator — sorted oldest-first; ‹=i-1=older, ›=i+1=newer, default=last */}
        <div className="flex items-center border border-gray-200 rounded-xl overflow-hidden bg-white">
          <button
            onClick={() => { const i = meetings.indexOf(selectedDate); if (i > 0) setSelectedDate(meetings[i - 1]) }}
            disabled={meetings.indexOf(selectedDate) <= 0}
            className="px-2 py-2 hover:bg-gray-50 text-gray-500 disabled:opacity-30 transition-colors"
            title={t('ui.older')}>
            <NavChevron dir="prev" size={15} />
          </button>
          <span className="text-sm font-semibold text-gray-900 min-w-[120px] text-center px-1">
            {selectedDate || '—'}
            {selectedDate === nextMeeting && <span className="ml-1 text-xs font-normal text-gray-400">{t('guests.next')}</span>}
            {selectedDate && <span className="ml-1 text-xs font-normal text-gray-400">· {guests.length}</span>}
          </span>
          <button
            onClick={() => { const i = meetings.indexOf(selectedDate); if (i < meetings.length - 1) setSelectedDate(meetings[i + 1]) }}
            disabled={meetings.indexOf(selectedDate) >= meetings.length - 1}
            className="px-2 py-2 hover:bg-gray-50 text-gray-500 disabled:opacity-30 transition-colors"
            title={t('ui.newer')}>
            <NavChevron dir="next" size={15} />
          </button>
        </div>

        {/* Add date */}
        {showAddDate ? (
          <div className="flex items-center gap-1.5">
            <input value={addDateVal} onChange={e => setAddDateVal(e.target.value)} placeholder={t('ui.ddmm')}
              className="border border-gray-200 rounded-lg px-2.5 py-1.5 text-sm w-20 focus:outline-none focus:border-red-400" />
            <button onClick={() => {
              const v = addDateVal.trim()
              if (v && !meetings.includes(v)) { setMeetings(m => [...m, v].sort((a, b) => parseDateStr(a) - parseDateStr(b))); setSelectedDate(v) }
              else if (v && meetings.includes(v)) setSelectedDate(v)
              setAddDateVal(''); setShowAddDate(false)
            }} className="text-xs px-2.5 py-1.5 rounded-lg text-white font-medium" style={{ background: RED }}>
              OK
            </button>
            <button onClick={() => { setShowAddDate(false); setAddDateVal('') }}
              className="text-xs px-2.5 py-1.5 rounded-lg bg-gray-100 text-gray-600">
              ✕
            </button>
          </div>
        ) : (
          <button onClick={() => setShowAddDate(true)}
            className="text-xs px-3 py-1.5 rounded-xl border border-dashed border-gray-300 text-gray-500 hover:border-gray-400 hover:text-gray-700 flex items-center gap-1 transition-colors">
            <Plus size={12} /> {t('ui.addDate')}
          </button>
        )}
        </div>
        {meetings.length > 1 && (
          <div className="flex gap-1.5 items-center">
            {meetings.map(d => (
              <button
                key={d}
                onClick={() => setSelectedDate(d)}
                title={d}
                className={cn('w-1.5 h-1.5 rounded-full transition-colors', d === selectedDate ? 'bg-red-500' : 'bg-gray-200 hover:bg-gray-400')}
              />
            ))}
          </div>
        )}
      </div>

      {(selectedDate || searchMode) && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-gray-600">
          <span className="font-semibold text-gray-900">{statGuests.length}</span> {t('guests.guests')} ·
          <span className="text-green-600 font-semibold">{paid}</span> {t('guests.paid')} ·
          <span className="text-gray-400">{statGuests.length - paid}</span> {t('guests.unpaid')} ·
          <span className="text-blue-600 font-semibold">{confirmed}</span> {t('ui.confirmedCount')}
        </div>
      )}

      <div className="relative">
        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder={t('guests.searchPlaceholder')}
          className="w-full pl-9 pr-4 py-2.5 border border-gray-200 rounded-xl text-sm focus:outline-none focus:border-red-400 bg-white" />
      </div>

      {searchMode && (
        <div className="text-sm text-gray-600">
          {t('ui.searchAll')} <span className="font-semibold text-gray-900">{allGuests === null ? '…' : shown.length}</span>
        </div>
      )}

      <div className="bg-white rounded-2xl shadow-sm overflow-x-auto">
        {loading ? (
          <div className="flex justify-center py-10"><Loader2 size={22} className="animate-spin text-gray-300" /></div>
        ) : shown.length === 0 ? (
          <div className="text-center py-10 text-gray-400 text-sm">{search ? t('guests.nothingFound') : t('guests.noGuests')}</div>
        ) : isMobile ? (
          <div className="divide-y divide-gray-100">
            {shown.map(g => (
              <div key={g.id} className="p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 font-medium text-gray-900 break-words">{g.name}{reviewBadges(g)}</div>
                  {typeBadge(g)}
                </div>
                <div className="flex items-center justify-between gap-3 text-sm">
                  {g.phone ? (
                    <a href={`tel:+${waPhone(g.phone)}`} className="inline-flex items-center gap-1 min-h-[44px] text-gray-700 whitespace-nowrap">
                      <Phone size={13} /><Ltr>{formatPhoneDisplay(g.phone)}</Ltr>
                    </a>
                  ) : <span className="text-gray-300">—</span>}
                  <div className="min-w-0 text-right text-gray-500 break-words">{specialtyCell(g)}</div>
                </div>
                <div className="text-sm text-gray-500 break-words">{t('ui.invitedByLabel')}: {g.invitedBy || '—'}</div>
                <div className="text-sm text-gray-500">{t('ui.colVisits')}: <span title={t('ui.visitsHint')}>{visitsCell(g)}</span></div>
                <div className="flex items-center flex-wrap gap-2">
                  {waButton(g, 'min-h-[44px] px-4')}
                  {confirmBadge(g)}
                  {payCell(g, 'min-h-[44px] min-w-[44px]')}
                  {!ro && <button onClick={() => setEditGuest(g)} title={t('ui.editGuest', { defaultValue: 'Изменить' })} aria-label={t('ui.editGuest', { defaultValue: 'Изменить' })}
                    className="ml-auto min-h-[44px] min-w-[44px] flex items-center justify-center text-gray-400 hover:text-gray-600">
                    <Edit2 size={16} />
                  </button>}
                  {!ro && <button onClick={() => setDeleteConfirm(g)} title={t('ui.deleteGuest')}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center text-gray-300 hover:text-red-500">
                    <Trash2 size={16} />
                  </button>}
                </div>
                {searchMode && <div className="text-xs text-gray-400">{t('ui.meetingLabel')}: {g.meetingDate}</div>}
              </div>
            ))}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-xs text-gray-400 uppercase tracking-wider">
                <th className="px-4 py-3 font-medium">{t('guests.colName')}</th>
                <th className="px-4 py-3 font-medium">{t('guests.colPhone')}</th>
                <th className="px-4 py-3 font-medium hidden md:table-cell">{t('guests.colSpecialty')}</th>
                <th className="px-4 py-3 font-medium hidden md:table-cell">{t('guests.colInvitedBy')}</th>
                <th className="px-4 py-3 font-medium">{t('ui.colGuestSub')}</th>
                <th className="px-4 py-3 font-medium" title={t('ui.visitsHint')}>{t('ui.colVisits')}</th>
                <th className="px-4 py-3 font-medium">{t('guests.colWA')}</th>
                <th className="px-4 py-3 font-medium">{t('ui.colConfirmation')}</th>
                <th className="px-4 py-3 font-medium">{t('guests.colPayment')}</th>
                {!searchMode && <th className="px-4 py-3 font-medium hidden lg:table-cell">Email</th>}
                {searchMode && <th className="px-4 py-3 font-medium">{t('ui.meetingLabel')}</th>}
                <th className="px-4 py-3 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {shown.map(g => (
                <tr key={g.id} className="border-b border-gray-50 hover:bg-gray-50/50">
                  <td className="px-4 py-3 font-medium text-gray-900">{g.name}{reviewBadges(g)}</td>
                  <td className="px-4 py-3 text-gray-500" style={{ whiteSpace: 'nowrap' }}>
                    <a href={`https://wa.me/${waPhone(g.phone)}`} target="_blank" rel="noopener noreferrer"
                      className="hover:text-green-600 flex items-center gap-1"><Phone size={11} /><Ltr>{formatPhoneDisplay(g.phone)}</Ltr></a>
                  </td>
                  <td className="px-4 py-3 text-gray-500 hidden md:table-cell">{specialtyCell(g)}</td>
                  <td className="px-4 py-3 text-gray-500 hidden md:table-cell">{g.invitedBy}</td>
                  <td className="px-4 py-3">{typeBadge(g)}</td>
                  <td className="px-4 py-3 text-gray-500 whitespace-nowrap" title={t('ui.visitsHint')}>{visitsCell(g)}</td>
                  <td className="px-4 py-3">{waButton(g, '')}</td>
                  <td className="px-4 py-3">{confirmBadge(g)}</td>
                  <td className="px-4 py-3">{payCell(g, '')}</td>
                  {!searchMode && <td className="px-4 py-3 text-gray-500 hidden lg:table-cell">{g.email}</td>}
                  {searchMode && <td className="px-4 py-3 text-gray-500" style={{ whiteSpace: 'nowrap' }}>{g.meetingDate}</td>}
                  <td className="px-4 py-3">
                    {!ro && <button onClick={() => setEditGuest(g)} title={t('ui.editGuest', { defaultValue: 'Изменить' })} aria-label={t('ui.editGuest', { defaultValue: 'Изменить' })}
                      className="text-gray-400 hover:text-gray-600 transition-colors me-2">
                      <Edit2 size={14} />
                    </button>}
                    {!ro && <button onClick={() => setDeleteConfirm(g)} title={t('ui.deleteGuest')}
                      className="text-gray-300 hover:text-red-500 transition-colors">
                      <Trash2 size={14} />
                    </button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}

// ─── Members Section ─────────────────────────────────────────────────────────

const fmtDay = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('ru-RU', { timeZone: 'Asia/Jerusalem' }) }

interface PwStatus {
  members: number; admins: number; with_password: number; logged_in: number; pending: number
  group_password: { set: boolean; set_at: string | null; version: number; sent: number; pending: number; logins: { days7: number; days30: number } }
  job: { kind: string; state: string; total: number; sent: number; failed: number; done: number; batch: number; batches: number; waiting: string | null; next_at: string | null; errors: { member_id: number; error: string }[]; reason: string | null } | null
  warnings: { at: string; reason: string }[]
}

// Personal passwords of the admins (task 18): they go out BY THEMSELVES; this panel only shows who has one, who signed in, progress and warnings.
// Used by the owner (card of a group).
function PasswordsPanel({ onDone }: { onDone?: () => void }) {
  const { t } = useTranslation()
  const ro = useRO()
  const [st, setSt] = useState<PwStatus | null>(null)
  const wasRunning = useRef(false)
  const load = useCallback(async () => {
    const r = await api('/api/passwords/status')
    if (r.ok) setSt(await r.json())
  }, [])
  useEffect(() => { if (!ro) load() }, [ro, load])
  const running = st?.job?.state === 'running'
  useEffect(() => {
    if (running) wasRunning.current = true
    else if (wasRunning.current) { wasRunning.current = false; onDone?.() }
    if (!running) return
    const id = setInterval(load, 3000)
    return () => clearInterval(id)
  }, [running, load, onDone])
  if (ro || !st) return null
  const job = st.job
  const wait = job?.next_at ? Math.max(0, Math.round((new Date(job.next_at).getTime() - Date.now()) / 1000)) : 0
  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm space-y-2">
      <div className="flex items-center gap-3 flex-wrap">
        <KeyRound size={16} className="text-gray-400" />
        <span className="text-sm text-gray-700">{t('members.pwAdminsSummary', { sent: st.with_password, total: st.admins, logged: st.logged_in })}</span>
      </div>
      {job && (running || job.state !== 'idle') && (
        <p className="text-xs text-gray-500">
          {running ? t('members.pwProgress', { done: job.done, total: job.total, batch: job.batch, batches: job.batches }) : t('members.pwFinished', { sent: job.sent, failed: job.failed })}
          {running && job.waiting && ` — ${t(job.waiting === 'batch' ? 'members.pwWaitBatch' : 'members.pwWaitMessage', { sec: wait })}`}
          {job.state === 'aborted' && <span className="text-red-600"> — {t('members.pwAborted')}{job.reason ? `: ${job.reason}` : ''}</span>}
        </p>
      )}
      {st.logged_in === 0 && <p className="text-xs text-amber-700">⚠️ {t('members.pwNoAdminSignedIn')}</p>}
      {st.warnings.map((w, i) => <p key={i} className="text-xs text-amber-700">⚠️ {w.reason}</p>)}
    </div>
  )
}

// The password of the group (task 18): Show, send to all, change and send to all, sign-in counter. Admins and the owner.
function GroupPasswordPanel() {
  const { t } = useTranslation()
  const ro = useRO()
  const [st, setSt] = useState<PwStatus | null>(null)
  const [shown, setShown] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const wasRunning = useRef(false)
  const load = useCallback(async () => {
    const r = await api('/api/passwords/status')
    if (r.ok) setSt(await r.json())
  }, [])
  useEffect(() => { if (!ro) load() }, [ro, load])
  const running = st?.job?.state === 'running'
  useEffect(() => {
    if (running) wasRunning.current = true
    else if (wasRunning.current) wasRunning.current = false
    if (!running) return
    const id = setInterval(load, 3000)
    return () => clearInterval(id)
  }, [running, load])
  const call = async (url: string) => {
    setErr('')
    const r = await api(url, { method: 'POST' })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) setErr(d.error === 'whatsapp_not_working' ? t('members.pwNoWhatsapp', { status: d.status || '' }) : (d.error || `HTTP ${r.status}`))
    setShown(null); load()
  }
  const show = async () => {
    if (shown !== null) { setShown(null); return }
    const r = await api('/api/group-password')
    const d = await r.json().catch(() => ({}))
    setShown(r.ok && d.password ? d.password : '')
  }
  if (ro || !st) return null
  const gp = st.group_password
  const job = st.job
  const wait = job?.next_at ? Math.max(0, Math.round((new Date(job.next_at).getTime() - Date.now()) / 1000)) : 0
  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm space-y-2">
      <div className="flex items-center gap-2"><KeyRound size={16} className="text-gray-400" /><h3 className="font-semibold text-gray-800 text-sm">{t('members.gpTitle')}</h3></div>
      <p className="text-xs text-gray-500">{t('members.gpHint')}</p>
      {!gp.set ? (
        <button onClick={() => call('/api/group-password/init')} className="text-xs px-4 py-2 rounded-xl text-white font-medium" style={{ background: RED }}>{t('members.gpInit')}</button>
      ) : (
        <>
          <div className="flex items-center gap-3 flex-wrap">
            <button onClick={show} className="text-xs px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 hover:border-gray-300">{shown !== null ? t('members.gpHide') : t('members.gpShow')}</button>
            {shown !== null && <code dir="ltr" className="text-sm bg-gray-100 rounded-lg px-3 py-1.5 select-all">{shown || '—'}</code>}
          </div>
          <p className="text-xs text-gray-500">{t('members.gpSummary', { sent: gp.sent, total: st.members })} · {t('members.gpLogins', { d7: gp.logins.days7, d30: gp.logins.days30 })}</p>
          <div className="flex gap-2 flex-wrap">
            <button disabled={running || gp.pending === 0} onClick={() => { if (window.confirm(t('members.gpSendAllConfirm'))) call('/api/group-password/send') }}
              className="text-xs px-4 py-2 rounded-xl text-white font-medium disabled:opacity-40" style={{ background: RED }}>
              {t('members.gpSendAll')}{gp.pending > 0 ? ` (${gp.pending})` : ''}
            </button>
            <button disabled={running} onClick={() => { if (window.confirm(t('members.gpChangeConfirm'))) call('/api/group-password/change') }}
              className="text-xs px-4 py-2 rounded-xl border border-red-200 text-red-700 bg-white font-medium disabled:opacity-40">
              {t('members.gpChange')}
            </button>
          </div>
        </>
      )}
      {job && job.kind === 'group' && (
        <p className="text-xs text-gray-500">
          {running ? t('members.pwProgress', { done: job.done, total: job.total, batch: job.batch, batches: job.batches }) : t('members.pwFinished', { sent: job.sent, failed: job.failed })}
          {running && job.waiting && ` — ${t(job.waiting === 'batch' ? 'members.pwWaitBatch' : 'members.pwWaitMessage', { sec: wait })}`}
          {job.state === 'aborted' && <span className="text-red-600"> — {t('members.pwAborted')}{job.reason ? `: ${job.reason}` : ''}</span>}
        </p>
      )}
      {err && <p className="text-xs text-red-600">{err}</p>}
    </div>
  )
}

// History of a card with "Revert" for every change (admins and the owner only).
interface ChangeRow { id: number; field: string; old_value: string; new_value: string; at: string; by: { kind: string; name?: string; ip?: string }; reverted: boolean; is_revert: boolean; revertible: boolean }
function ChangeHistory({ memberId }: { memberId: number }) {
  const { t } = useTranslation()
  const [rows, setRows] = useState<ChangeRow[] | null>(null)
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => {
    const r = await api(`/api/members/${memberId}/changes`)
    if (r.ok) setRows(await r.json())
  }, [memberId])
  useEffect(() => { load() }, [load])
  const revert = async (id: number) => {
    const r = await api(`/api/member-changes/${id}/revert`, { method: 'POST' })
    const d = await r.json().catch(() => ({}))
    setMsg(r.ok ? t('members.revertDone') : (d.error || `HTTP ${r.status}`)); load()
  }
  const who = (b: ChangeRow['by']) => b.kind === 'admin' ? (b.name || 'admin') : b.kind === 'group_password' ? `${t('members.byGroupPassword')}${b.ip ? ` (${b.ip})` : ''}` : t('members.byOwner')
  const val = (f: string, v: string) => f === 'socials' ? `${(() => { try { return JSON.parse(v || '[]').length } catch { return 0 } })()} ×` : f === 'active' ? (v === '1' ? t('common.active') : t('common.inactive')) : (v || '—')
  return (
    <div className="mt-4 border-t border-gray-100 pt-3">
      <h4 className="text-xs font-semibold text-gray-500 mb-2">{t('members.historyTitle')}</h4>
      {rows && rows.length === 0 && <p className="text-xs text-gray-400">{t('members.historyEmpty')}</p>}
      <div className="space-y-1.5 max-h-48 overflow-y-auto">
        {(rows || []).map(c => (
          <div key={c.id} className={cn('text-xs flex items-start gap-2', c.reverted && 'opacity-50')}>
            <div className="flex-1 min-w-0">
              <span className="font-medium text-gray-700">{t(`members.fieldNames.${c.field}`)}</span>
              {c.field === 'created' ? <> — {t('members.created')}</> : <>: <span className="text-gray-400 line-through break-all">{val(c.field, c.old_value)}</span> → <span className="text-gray-700 break-all">{val(c.field, c.new_value)}</span></>}
              <div className="text-gray-400">{fmtDay(c.at)} · {who(c.by)}{c.reverted ? ` · ${t('members.reverted')}` : ''}</div>
            </div>
            {c.revertible && <button onClick={() => revert(c.id)} className="px-2 py-1 rounded-lg border border-gray-200 text-gray-600 hover:border-gray-300 flex-shrink-0">{t('members.revert')}</button>}
          </div>
        ))}
      </div>
      {msg && <p className="text-xs text-gray-500 mt-1">{msg}</p>}
    </div>
  )
}

function MembersSection() {
  const ro = useRO()
  const mectx = useContext(MeCtx)
  const [onlyNeverLoggedIn, setOnlyNeverLoggedIn] = useState(false)
  const { t, i18n } = useTranslation()
  const [positionDefs, setPositionDefs] = useState<PositionDef[]>([])
  const [assignments, setAssignments] = useState<Record<number, PositionAssignment[]>>({})
  const [members, setMembers] = useState<Member[]>([])
  const [memberSocials, setMemberSocials] = useState<Record<number, MemberSocial[]>>({})
  const [search, setSearch] = useState('')
  const [showInactive, setShowInactive] = useState(false)
  const [editingMember, setEditingMember] = useState<Member | null | undefined>(undefined) // undefined = closed, null = new
  const [inviteModal, setInviteModal] = useState<Member | null>(null)
  const [nextMeeting, setNextMeeting] = useState('')
  const [loading, setLoading] = useState(true)
  const [birthdays, setBirthdays] = useState<(Member & { daysUntil: number })[]>([])
  const [reordering, setReordering] = useState(false)
  const [reorderList, setReorderList] = useState<Member[]>([])
  const [savingOrder, setSavingOrder] = useState(false)
  const [orderToast, setOrderToast] = useState('')
  const dragIdx = useRef<number | null>(null)

  const load = useCallback(async () => {
    const [m, s, b, pos] = await Promise.all([
      api('/api/members').then(r => r.json()),
      api('/api/settings/next-meeting').then(r => r.json()),
      api('/api/birthdays/upcoming?days=14').then(r => r.json()),
      api('/api/positions').then(r => r.json()).catch(() => ({ positions: [], assignments: {} })),
    ])
    setPositionDefs(pos.positions || [])
    setAssignments(pos.assignments || {})
    setMembers(m)
    setNextMeeting(s.date || '')
    setBirthdays(b)
    setLoading(false)
    // Fetch socials for active members
    const active: Member[] = m.filter((x: Member) => x.active)
    const socialsEntries = await Promise.all(
      active.map((mem: Member) => api(`/api/members/${mem.id}/socials`).then(r => r.json()).then((s: MemberSocial[]) => [mem.id, s] as const))
    )
    setMemberSocials(Object.fromEntries(socialsEntries))
  }, [])

  useEffect(() => { load() }, [load])

  const [justAdded, setJustAdded] = useState<Member | null>(null)
  const [gpMsg, setGpMsg] = useState('')
  const sendGroupPassword = async (m: Member) => {
    setGpMsg('')
    const r = await api(`/api/members/${m.id}/group-password/send`, { method: 'POST' })
    const d = await r.json().catch(() => ({}))
    if (r.ok) { setGpMsg(t('members.gpSentTo', { name: m.name })); setJustAdded(null) }
    else setGpMsg(d.error === 'whatsapp_not_working' ? t('members.pwNoWhatsapp', { status: d.status || '' }) : d.error === 'too_soon' ? t('members.gpTooSoon') : (d.error || `HTTP ${r.status}`))
  }
  const onSaved = (saved: Member, wasNew = false) => {
    if (wasNew) setJustAdded(saved)
    setMembers(ms => {
      const idx = ms.findIndex(m => m.id === saved.id)
      return idx >= 0 ? ms.map(m => m.id === saved.id ? saved : m) : [...ms, saved]
    })
    setEditingMember(undefined)
    load()
  }

  // A deleted card is not brought back: the person is created anew
  const removeMember = async (m: Member) => {
    const r = await api(`/api/members/${m.id}`, { method: 'DELETE' })
    if (r.ok) setMembers(ms => ms.map(x => x.id === m.id ? { ...x, active: 0 } : x))
  }
  // A card with a position that grants admin rights: its phone and its deletion are protected from the group-password role
  const isAdminCard = (m: Member) => (assignments[m.id] || []).some(a => !!positionDefs.find(x => x.id === a.position_id)?.grants_admin)
  const sendPersonalPassword = async (m: Member) => {
    if (!window.confirm(t('members.pwSendOneConfirm', { name: m.name }))) return
    setGpMsg('')
    const r = await api(`/api/members/${m.id}/password/send`, { method: 'POST' })
    const d = await r.json().catch(() => ({}))
    setGpMsg(r.ok ? t('members.pwSentOne', { name: m.name }) : d.error === 'whatsapp_not_working' ? t('members.pwNoWhatsapp', { status: d.status || '' }) : (d.error || `HTTP ${r.status}`))
  }

  const enterReorder = () => {
    setReorderList(members.filter(m => m.active))
    setReordering(true)
  }
  const exitReorder = () => setReordering(false)

  const onDragStart = (idx: number) => { dragIdx.current = idx }
  const onDragOver = (e: React.DragEvent, idx: number) => {
    e.preventDefault()
    const from = dragIdx.current
    if (from === null || from === idx) return
    setReorderList(list => {
      const next = [...list]
      const [item] = next.splice(from, 1)
      next.splice(idx, 0, item)
      dragIdx.current = idx
      return next
    })
  }

  const saveOrder = async () => {
    setSavingOrder(true)
    await api('/api/members/reorder', { method: 'PUT', body: JSON.stringify({ order: reorderList.map(m => m.id) }) })
    setSavingOrder(false)
    setReordering(false)
    setOrderToast(t('ui.orderSaved'))
    setTimeout(() => setOrderToast(''), 3000)
    load()
  }

  const displayed = members
    .filter(m => !onlyNeverLoggedIn || (m.active && !m.last_login_at))
    .filter(m => showInactive || m.active)
    .filter(m => `${m.name} ${m.profession}`.toLowerCase().includes(search.toLowerCase()))

  return (
    <div className="space-y-5">
      {orderToast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-gray-900 text-white px-5 py-3 rounded-xl text-sm shadow-lg z-50 whitespace-nowrap">
          {orderToast}
        </div>
      )}

      {(justAdded || gpMsg) && (
        <div className="bg-white rounded-2xl p-4 shadow-sm flex items-center gap-3 flex-wrap">
          {justAdded && <span className="text-sm text-gray-700">{t('members.gpAdded', { name: justAdded.name })}</span>}
          {justAdded && <button onClick={() => sendGroupPassword(justAdded)} className="text-xs px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 hover:border-gray-300 flex items-center gap-1.5">
            <KeyRound size={13} /> {t('members.gpSendOne')}
          </button>}
          {gpMsg && <span className="text-xs text-gray-600">{gpMsg}</span>}
          <button onClick={() => { setJustAdded(null); setGpMsg('') }} className="ml-auto p-1 rounded hover:bg-gray-100 text-gray-300"><X size={14} /></button>
        </div>
      )}

      {/* Birthdays block */}
      {birthdays.length > 0 && (
        <div className="bg-white rounded-2xl p-5 shadow-sm">
          <h2 className="font-semibold text-gray-800 mb-3">{t('members.upcomingBirthdays')}</h2>
          {birthdays.map(m => <BirthdayRow key={m.id} member={m} />)}
        </div>
      )}

      <div className="flex items-center justify-between flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-gray-900">{t('members.title')}</h1>
        <div className="flex gap-2">
          {!reordering && <>
            {!ro && <button onClick={enterReorder}
              className="text-xs px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-600 hover:border-gray-300 flex items-center gap-1.5">
              ⠿ {t('ui.reorder')}
            </button>}
            <a href="/members-catalog" target="_blank"
              className="text-xs px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-600 hover:border-gray-300 flex items-center gap-1.5">
              🌐 {t('ui.catalog')}
            </a>
            <button onClick={() => downloadFile('/api/pdf/members', 'members.pdf')}
              className="text-xs px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-600 hover:border-gray-300 flex items-center gap-1.5">
              <Download size={13} />
            </button>
            <button onClick={() => setEditingMember(null)}
              className="text-xs px-4 py-2 rounded-xl text-white flex items-center gap-1.5" style={{ background: RED }}>
              <Plus size={14} /> {t('members.addMember')}
            </button>
          </>}
          {reordering && <>
            <button onClick={exitReorder}
              className="text-xs px-3 py-2 rounded-xl border border-gray-200 bg-white text-gray-500 hover:border-gray-300">
              {t('common.cancel')}
            </button>
            <button onClick={saveOrder} disabled={savingOrder}
              className="text-xs px-4 py-2 rounded-xl text-white flex items-center gap-1.5 disabled:opacity-50" style={{ background: RED }}>
              {savingOrder ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
              {t('ui.saveOrder')}
            </button>
          </>}
        </div>
      </div>

      {reordering ? (
        <div className="bg-white rounded-2xl shadow-sm p-4">
          <p className="text-xs text-gray-400 mb-3">{t('ui.dragHint')}</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
            {reorderList.map((m, idx) => (
              <div key={m.id}
                draggable
                onDragStart={() => onDragStart(idx)}
                onDragOver={e => onDragOver(e, idx)}
                onDrop={e => e.preventDefault()}
                className="flex items-center gap-2 px-3 py-2.5 bg-gray-50 border border-gray-200 rounded-xl cursor-grab active:cursor-grabbing select-none hover:border-gray-300 hover:shadow-sm transition-all">
                <span className="text-gray-300 text-lg leading-none flex-shrink-0">⠿</span>
                <Avatar member={m} size={40} />
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-gray-700 leading-tight">{m.name}</p>
                  <p className="text-[11px] text-gray-400 truncate">{m.profession}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
      <div className="flex gap-3 items-center">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder={t('members.searchPlaceholder')}
            className="w-full pl-9 pr-4 py-2.5 border border-gray-200 rounded-xl text-sm focus:outline-none focus:border-red-400 bg-white" />
        </div>
        <label className="flex items-center gap-2 text-sm text-gray-500 cursor-pointer whitespace-nowrap">
          <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} className="rounded" />
          {t('members.showInactive')}
        </label>
        {!ro && (
          <label className="flex items-center gap-2 text-sm text-gray-500 cursor-pointer whitespace-nowrap">
            <input type="checkbox" checked={onlyNeverLoggedIn} onChange={e => setOnlyNeverLoggedIn(e.target.checked)} className="rounded" />
            {t('members.filterNeverLoggedIn')}
          </label>
        )}
      </div>

      {loading ? (
        <div className="flex justify-center py-12"><Loader2 size={22} className="animate-spin text-gray-300" /></div>
      ) : (
        <div className="bg-white rounded-2xl shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-xs text-gray-400 uppercase tracking-wider">
                <th className="px-4 py-3 font-medium w-10" />
                <th className="px-4 py-3 font-medium">{t('members.colName')}</th>
                <th className="px-4 py-3 font-medium hidden md:table-cell">{t('members.colProfession')}</th>
                <th className="px-4 py-3 font-medium hidden lg:table-cell">{t('members.colPhone')}</th>
                <th className="px-4 py-3 font-medium hidden xl:table-cell">{t('members.colBirthday')}</th>
                <th className="px-4 py-3 font-medium hidden lg:table-cell">{t('ui.positions')}</th>
                <th className="px-4 py-3 font-medium">{t('members.colSocials')}</th>
                {!ro && <th className="px-4 py-3 font-medium hidden xl:table-cell">{t('members.colPasswordSent')}</th>}
                {!ro && <th className="px-4 py-3 font-medium hidden xl:table-cell">{t('members.colLastLogin')}</th>}
                <th className="px-4 py-3 font-medium w-20">{t('members.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {displayed.map(m => (
                <tr key={m.id} className={cn('border-b border-gray-50 hover:bg-gray-50/50 transition-colors', !m.active && 'opacity-50')}>
                  <td className="px-4 py-2.5">
                    <Avatar member={m} size={36} />
                  </td>
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-gray-900">{m.name}</p>
                    <p className="text-xs text-gray-400 md:hidden">{m.profession}</p>
                  </td>
                  <td className="px-4 py-2.5 text-gray-500 hidden md:table-cell">{m.profession}</td>
                  <td className="px-4 py-2.5 hidden lg:table-cell">
                    {m.phone && (
                      <a href={`https://wa.me/${waPhone(m.phone)}`} target="_blank" rel="noopener noreferrer"
                        className="text-gray-500 hover:text-green-600 flex items-center gap-1 text-xs">
                        <Phone size={11} /> <Ltr>{formatPhoneDisplay(m.phone)}</Ltr>
                      </a>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-gray-400 text-xs hidden xl:table-cell">
                    {m.birthday && <span>🎂 {m.birthday}</span>}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-gray-600 hidden lg:table-cell">
                    {(assignments[m.id] || []).map(a => {
                      const p = positionDefs.find(x => x.id === a.position_id)
                      return p ? <div key={a.position_id}>{a.is_head ? '★ ' : ''}{positionName(p, i18n.language)}</div> : null
                    })}
                  </td>
                  <td className="px-4 py-2.5">
                    <SocialIcons socials={memberSocials[m.id] || []} />
                  </td>
                  {!ro && <td className="px-4 py-2.5 text-xs text-gray-500 hidden xl:table-cell whitespace-nowrap">{m.password_sent_at ? fmtDay(m.password_sent_at) : '—'}</td>}
                  {!ro && <td className="px-4 py-2.5 text-xs hidden xl:table-cell whitespace-nowrap">
                    {m.last_login_at ? <span className="text-gray-500">{fmtDay(m.last_login_at)}</span> : <span className="text-amber-600">{t('members.neverLoggedIn')}</span>}
                  </td>}
                  <td className="px-4 py-2.5">
                    <div className="flex gap-1">
                      <button onClick={() => setEditingMember(m)}
                        className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 hover:text-gray-600" title={t('members.editTitle')}>
                        <Edit2 size={14} />
                      </button>
                      {m.active ? <button onClick={() => sendGroupPassword(m)}
                        className="p-1.5 rounded-lg hover:bg-amber-50 text-gray-400 hover:text-amber-600" title={t('members.gpSendOne')}>
                        <KeyRound size={14} />
                      </button> : null}
                      {!ro && <button onClick={() => setInviteModal(m)}
                        className="p-1.5 rounded-lg hover:bg-blue-50 text-gray-400 hover:text-blue-600" title={t('members.inviteTitle')}>
                        <UserCheck size={14} />
                      </button>}
                      {!ro && m.active && isAdminCard(m) ? <button onClick={() => sendPersonalPassword(m)}
                        className="p-1.5 rounded-lg hover:bg-amber-50 text-gray-400 hover:text-amber-600" title={t('members.pwSendOne')}>
                        <ShieldCheck size={14} />
                      </button> : null}
                      {m.active && !(ro && isAdminCard(m)) && <button onClick={() => removeMember(m)}
                        className="p-1.5 rounded-lg text-gray-400 transition-colors hover:bg-red-50 hover:text-red-500"
                        title={t('members.deactivate')}>
                        <Trash2 size={14} />
                      </button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {displayed.length === 0 && (
            <div className="text-center py-10 text-gray-400 text-sm">{t('members.noMembers')}</div>
          )}
        </div>
      )}
        </>
      )}

      <AnimatePresence>
        {editingMember !== undefined && (
          <MemberModal
            member={editingMember}
            positions={positionDefs}
            assigned={editingMember ? (assignments[editingMember.id] || []) : []}
            onClose={() => setEditingMember(undefined)}
            onSaved={onSaved}
            readOnlyRole={ro}
            phoneLocked={ro && !!editingMember && isAdminCard(editingMember)}
          />
        )}
        {inviteModal && (
          <InviteModal members={members.filter(m => m.active)} defaultMember={inviteModal} nextMeeting={nextMeeting} onClose={() => setInviteModal(null)} />
        )}
      </AnimatePresence>
    </div>
  )
}

// ─── Voting Section ──────────────────────────────────────────────────────────

function VotingSection() {
  const ro = useRO()
  const { t } = useTranslation()
  const [status, setStatus] = useState<VotingStatus | null>(null)
  const [allResults, setAllResults] = useState<{ date: string; results: VoteResult[] }[]>([])
  const [loading, setLoading] = useState(false)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [openHistoryDate, setOpenHistoryDate] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [s, r] = await Promise.all([
      api('/api/voting/status').then(x => x.json()),
      api('/api/voting/results').then(x => x.json()),
    ])
    setStatus(s)
    setAllResults(Array.isArray(r) ? r : [])
    setLastUpdated(new Date())
  }, [])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    if (!status?.open) return
    const interval = setInterval(() => { load() }, 10000)
    return () => clearInterval(interval)
  }, [status?.open, load])

  const openVoting = async () => { setLoading(true); await api('/api/voting/open', { method: 'POST' }); await load(); setLoading(false) }
  const closeVoting = async () => {
    setLoading(true); await api('/api/voting/close', { method: 'POST' })
    const cur = allResults.find(x => x.date === status?.meetingDate)?.results ?? []
    if (cur[0]) confetti({ particleCount: 100, spread: 70, origin: { y: 0.6 } })
    await load(); setLoading(false)
  }

  const currentResults = allResults[0]?.results ?? []
  const history = allResults.slice(1)
  const maxVotes = currentResults[0]?.votes || 1
  const medals = ['🥇', '🥈', '🥉']

  const ResultBar = ({ r, i, max }: { r: VoteResult; i: number; max: number }) => (
    <div className="flex items-center gap-3">
      <div className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0"
        style={i === 0 ? { background: '#FEF3C7', color: '#D97706' } : { background: '#F3F4F6', color: '#6B7280' }}>
        {i < 3 ? medals[i] : i + 1}
      </div>
      <div className="flex-1">
        <div className="flex justify-between text-sm mb-1">
          <span className="font-medium text-gray-800">{r.candidateName}</span>
          <span className="text-gray-500">{r.votes}</span>
        </div>
        <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
          <div className="h-full rounded-full" style={{ width: `${(r.votes / max) * 100}%`, background: i === 0 ? '#F59E0B' : RED }} />
        </div>
      </div>
    </div>
  )

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-gray-900">{t('voting.title')}</h1>

      {/* Status + controls */}
      <div className="bg-white rounded-2xl p-6 shadow-sm">
        <div className="flex items-center gap-4 flex-wrap">
          <div className={cn('flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold',
            status?.open ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-600')}>
            <div className={cn('w-2.5 h-2.5 rounded-full', status?.open ? 'bg-green-500 animate-pulse' : 'bg-gray-400')} />
            {status?.open ? t('voting.isOpen') : t('voting.isClosed')}
          </div>
          {status && <div className="text-sm text-gray-500"><span className="font-semibold text-gray-900">{status.voteCount}</span> / {status.expected} votes</div>}
          {!ro && <div className="flex gap-2 ml-auto">
            {!status?.open
              ? <button onClick={openVoting} disabled={loading} className="px-4 py-2 rounded-xl text-white text-sm font-medium disabled:opacity-50" style={{ background: RED }}>
                  {loading ? <Loader2 size={14} className="animate-spin" /> : t('voting.openVoting')}
                </button>
              : <button onClick={closeVoting} disabled={loading} className="px-4 py-2 rounded-xl bg-gray-800 text-white text-sm font-medium disabled:opacity-50">
                  {loading ? <Loader2 size={14} className="animate-spin" /> : t('voting.closeVoting')}
                </button>
            }
          </div>}
        </div>
      </div>

      {/* History: previous meetings — shown directly below controls */}
      {history.length > 0 && (
        <div className="bg-white rounded-2xl p-6 shadow-sm">
          <h2 className="font-semibold text-gray-800 mb-4">{t('ui.votingHistory')}</h2>
          <div className="space-y-2">
            {history.map(entry => {
              const maxV = entry.results[0]?.votes || 1
              const isOpen = openHistoryDate === entry.date
              return (
                <div key={entry.date} className="border border-gray-100 rounded-xl overflow-hidden">
                  <button
                    onClick={() => setOpenHistoryDate(isOpen ? null : entry.date)}
                    className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-gray-50 transition-colors">
                    <span className="font-semibold text-gray-800 text-sm">{entry.date}</span>
                    <div className="flex items-center gap-3">
                      {entry.results[0] && (
                        <span className="text-xs text-gray-400">🥇 {entry.results[0].candidateName} · {entry.results[0].votes} {t('dashboard.votes')}</span>
                      )}
                      <ChevronDown size={14} className={cn('text-gray-400 transition-transform flex-shrink-0', isOpen && 'rotate-180')} />
                    </div>
                  </button>
                  {isOpen && (
                    <div className="px-4 pb-4 pt-1 space-y-3">
                      {entry.results.map((r, i) => <ResultBar key={r.candidateId} r={r} i={i} max={maxV} />)}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Current meeting results */}
      {currentResults.length > 0 && (
        <div className="bg-white rounded-2xl p-6 shadow-sm">
          <h2 className="font-semibold text-gray-800 mb-0.5">{t('voting.currentResults')}</h2>
          <p className="text-xs text-gray-400 mb-4">
            {status?.open
              ? t('voting.updatesEveryWithLast', { time: lastUpdated?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) ?? '—' })
              : t('voting.lastUpdated', { time: lastUpdated?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) ?? '—' })
            }
          </p>
          <div className="space-y-3">
            {currentResults.map((r, i) => <ResultBar key={r.candidateId} r={r} i={i} max={maxVotes} />)}
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Group Value Section ─────────────────────────────────────────────────────

function GroupValueSection() {
  const ro = useRO()
  const { t } = useTranslation()
  const [period, setPeriod] = useState<Period>('all')
  const [history, setHistory] = useState<MeetingStatEntry[]>([])
  const [yearly, setYearly] = useState<{ current_year: YearBucket; prev_year: YearBucket; prev_prev_year: YearBucket } & StatTotals | null>(null)
  const [historyExpanded, setHistoryExpanded] = useState(false)

  // Calculator state
  const today = new Date()
  const [meetingDate, setMeetingDate] = useState(
    `${String(today.getDate()).padStart(2,'0')}/${String(today.getMonth()+1).padStart(2,'0')}/${String(today.getFullYear()).slice(2)}`
  )
  const [pending, setPending] = useState<PendingRow[]>([])
  const [nextLocalId, setNextLocalId] = useState(1)

  // Current input row
  const [inp1on1, setInp1on1] = useState(0)
  const [inpRef, setInpRef] = useState(0)
  const [inpDeals, setInpDeals] = useState(0)
  const [inpAmounts, setInpAmounts] = useState('')

  // Save modal
  const [showModal, setShowModal] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveToast, setSaveToast] = useState('')

  // Derived from amount text
  const parsedAmts = inpAmounts.split(',').map(s => Number(s.trim())).filter(n => n > 0 && !isNaN(n))
  const inpAmount = parsedAmts.reduce((a, b) => a + b, 0)

  // Pending totals
  const pt = pending.reduce((acc, r) => ({
    meetings_1on1: acc.meetings_1on1 + r.meetings_1on1,
    referrals:     acc.referrals     + r.referrals,
    closed_deals:  acc.closed_deals  + r.closed_deals,
    deal_amount:   acc.deal_amount   + r.deal_amount,
  }), { meetings_1on1: 0, referrals: 0, closed_deals: 0, deal_amount: 0 })

  const loadHistory = useCallback(async () => {
    const data: MeetingStatEntry[] = await api('/api/meeting-stats').then(r => r.json())
    data.sort((a, b) => {
      const parse = (s: string) => { const [dd, mm, yy] = s.split('/').map(Number); return new Date(2000 + yy, mm - 1, dd).getTime() }
      return parse(b.meeting_date) - parse(a.meeting_date)
    })
    setHistory(data)
  }, [])

  useEffect(() => { loadHistory() }, []) // eslint-disable-line

  useEffect(() => {
    api('/api/group-value/totals').then(r => r.json()).then(d => setYearly(d)).catch(() => {})
  }, [])

  const filteredTotals = useMemo<StatTotals | null>(() => {
    if (!history.length) return null
    const now = Date.now()
    let filtered = history
    if (period === 'year') {
      // Отчётный год BNI: 1 октября — 30 сентября (та же граница, что и bniYearRange(0) на сервере)
      const todayD = new Date()
      const y = todayD.getMonth() >= 9 ? todayD.getFullYear() : todayD.getFullYear() - 1
      const yearStartMs = new Date(y, 9, 1).getTime()
      filtered = history.filter(e => {
        const [dd, mm, yy] = e.meeting_date.split('/').map(Number)
        return new Date(2000 + yy, mm - 1, dd).getTime() >= yearStartMs
      })
    } else {
      const days = period === 'week' ? 7 : period === 'month' ? 30 : period === 'quarter' ? 90 : null
      const cutoffMs = days ? days * 24 * 60 * 60 * 1000 : null
      filtered = cutoffMs
        ? history.filter(e => {
            const [dd, mm, yy] = e.meeting_date.split('/').map(Number)
            return now - new Date(2000 + yy, mm - 1, dd).getTime() <= cutoffMs
          })
        : history
    }
    return {
      total_1on1:      filtered.reduce((s, e) => s + (e.meetings_1on1 || 0), 0),
      total_referrals: filtered.reduce((s, e) => s + (e.referrals     || 0), 0),
      total_deals:     filtered.reduce((s, e) => s + (e.closed_deals  || 0), 0),
      total_amount:    filtered.reduce((s, e) => s + (e.deal_amount   || 0), 0),
    }
  }, [history, period])

  const addRow = () => {
    if (!inp1on1 && !inpRef && !inpDeals && !inpAmount) return
    setPending(p => [...p, { localId: nextLocalId, meetings_1on1: inp1on1, referrals: inpRef, closed_deals: inpDeals, deal_amount: inpAmount }])
    setNextLocalId(n => n + 1)
    setInp1on1(0); setInpRef(0); setInpDeals(0); setInpAmounts('')
  }

  const removeRow = (id: number) => setPending(p => p.filter(r => r.localId !== id))

  const openModal = () => {
    if (!meetingDate || !pending.length) return
    confetti({ particleCount: 80, spread: 60, origin: { y: 0.5 } })
    setShowModal(true)
  }

  const confirmSave = async () => {
    setSaving(true)
    try {
      const resp = await api('/api/meeting-stats', { method: 'POST', body: JSON.stringify({ meeting_date: meetingDate, ...pt }) })
      const data = await resp.json()
      const report = `📊 BNI Report ${meetingDate}:\n🤝 1-on-1: ${pt.meetings_1on1}\n📄 Referrals: ${pt.referrals}\n🔐 Deals: ${pt.closed_deals}\n💰 Total: ₪${pt.deal_amount.toLocaleString()}`
      try { await navigator.clipboard.writeText(report) } catch {}
      setPending([]); setShowModal(false)
      loadHistory()
      if (data.updated) {
        setSaveToast(t('ui.dataAdded', { date: meetingDate }))
        setTimeout(() => setSaveToast(''), 4000)
      }
    } finally { setSaving(false) }
  }

  const deleteHistoryEntry = async (id: number) => {
    await api(`/api/meeting-stats/${id}`, { method: 'DELETE' })
    setHistory(h => h.filter(e => e.id !== id))
  }

  const PERIODS: { id: Period; label: string }[] = [
    { id: 'week', label: t('groupValue.week') }, { id: 'month', label: t('groupValue.month') },
    { id: 'quarter', label: t('groupValue.quarter') }, { id: 'year', label: t('groupValue.year') },
    { id: 'all', label: t('groupValue.allTime') },
  ]

  const Counter = ({ value, onChange }: { value: number; onChange: (v: number) => void }) => (
    <div className="flex items-center justify-center gap-1">
      <button onClick={() => onChange(Math.max(0, value - 1))}
        className="w-7 h-7 rounded-lg bg-gray-200 hover:bg-gray-300 text-gray-700 text-base leading-none flex items-center justify-center flex-shrink-0">−</button>
      <input
        type="number" min={0} value={value}
        onChange={e => onChange(Math.max(0, parseInt(e.target.value) || 0))}
        className="w-10 text-center text-sm font-bold text-gray-900 bg-transparent border-0 focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
      />
      <button onClick={() => onChange(value + 1)}
        className="w-7 h-7 rounded-lg bg-gray-200 hover:bg-gray-300 text-gray-700 text-base leading-none flex items-center justify-center flex-shrink-0">+</button>
    </div>
  )

  return (
    <div className="space-y-5">
      {saveToast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-gray-900 text-white px-5 py-3 rounded-xl text-sm shadow-lg z-50 whitespace-nowrap">
          {saveToast}
        </div>
      )}
      <h1 className="text-2xl font-bold text-gray-900">Group Value</h1>

      {/* Period filter */}
      <div className="flex gap-1.5">
        {PERIODS.map(p => (
          <button key={p.id} onClick={() => setPeriod(p.id)}
            className={cn('px-3 py-1.5 rounded-full text-xs font-medium transition-all',
              period === p.id ? 'text-white' : 'bg-white text-gray-500 border border-gray-200')}
            style={period === p.id ? { background: RED } : {}}>
            {p.label}
          </button>
        ))}
      </div>

      {/* KPI Totals */}
      {filteredTotals && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {([
            { label: t('groupValue.oneOnOne'),    value: filteredTotals.total_1on1,                                 icon: <Handshake size={18} />,  color: 'bg-blue-50 text-blue-600' },
            { label: t('groupValue.referrals'),   value: filteredTotals.total_referrals,                            icon: <Users size={18} />,      color: 'bg-purple-50 text-purple-600' },
            { label: t('groupValue.closedDeals'), value: filteredTotals.total_deals,                                icon: <Trophy size={18} />,     color: 'bg-amber-50 text-amber-600' },
            { label: t('groupValue.totalAmount'), value: `₪${(filteredTotals.total_amount||0).toLocaleString()}`,   icon: <DollarSign size={18} />, color: 'bg-green-50 text-green-600' },
          ] as { label: string; value: string|number; icon: React.ReactNode; color: string }[]).map(c => (
            <div key={c.label} className="bg-white rounded-2xl p-5 shadow-sm">
              <div className={cn('inline-flex p-2.5 rounded-xl mb-2', c.color)}>{c.icon}</div>
              <p className="text-xl font-bold text-gray-900">{c.value}</p>
              <p className="text-xs text-gray-500">{c.label}</p>
            </div>
          ))}
        </div>
      )}

      {/* ── Calculator: open to everybody who is signed in (task: somebody enters the numbers during the meeting) ── */}
      <div className="bg-white rounded-2xl p-5 shadow-sm">
        <div className="flex items-center gap-3 mb-4 flex-wrap">
          <h2 className="font-semibold text-gray-800">{t('groupValue.meetingEntry')}</h2>
          <div className="ml-auto flex items-center gap-2">
            <span className="text-xs text-gray-500">{t('groupValue.date')}</span>
            <DatePickerInput value={meetingDate} onChange={setMeetingDate} />
          </div>
        </div>

        {/* Input row — 4 equal columns */}
        <div className="grid grid-cols-4 gap-3 mb-4">
          {[
            { label: t('groupValue.oneOnOne'),  node: <input type="number" min={0} value={inp1on1 || ''} onChange={e => setInp1on1(Math.max(0, parseInt(e.target.value) || 0))} onKeyDown={e => e.key === 'Enter' && addRow()} className="w-full h-9 border border-gray-200 rounded-lg px-2 text-center text-sm focus:outline-none focus:border-red-400" /> },
            { label: t('groupValue.referrals'), node: <input type="number" min={0} value={inpRef || ''} onChange={e => setInpRef(Math.max(0, parseInt(e.target.value) || 0))} onKeyDown={e => e.key === 'Enter' && addRow()} className="w-full h-9 border border-gray-200 rounded-lg px-2 text-center text-sm focus:outline-none focus:border-red-400" /> },
            { label: t('groupValue.deals'),     node: <input type="number" min={0} value={inpDeals || ''} onChange={e => setInpDeals(Math.max(0, parseInt(e.target.value) || 0))} onKeyDown={e => e.key === 'Enter' && addRow()} className="w-full h-9 border border-gray-200 rounded-lg px-2 text-center text-sm focus:outline-none focus:border-red-400" /> },
            { label: t('groupValue.amountLabel'), node:
              <input value={inpAmounts} onChange={e => setInpAmounts(e.target.value)}
                placeholder={t('groupValue.amountsPlaceholder')} onKeyDown={e => e.key === 'Enter' && addRow()}
                className="w-full h-9 border border-gray-200 rounded-lg px-2 text-center text-sm focus:outline-none focus:border-red-400" />
            },
          ].map(col => (
            <div key={col.label} className="bg-gray-50 rounded-xl p-3">
              <p className="text-[11px] text-gray-400 text-center mb-2 font-medium uppercase tracking-wide">{col.label}</p>
              {col.node}
            </div>
          ))}
        </div>

        <button onClick={addRow}
          className="w-full py-2.5 rounded-xl border-2 border-dashed border-gray-200 text-gray-400 text-sm hover:border-red-300 hover:text-red-500 transition-colors flex items-center justify-center gap-2">
          <Plus size={15} /> {t('groupValue.addRow')}
        </button>
      </div>

      {/* Pending table */}
      {pending.length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-gray-400 uppercase tracking-wider">
                <th className="px-4 py-3 font-medium text-left">#</th>
                <th className="px-4 py-3 font-medium text-center">{t('groupValue.oneOnOne')}</th>
                <th className="px-4 py-3 font-medium text-center">{t('groupValue.referrals')}</th>
                <th className="px-4 py-3 font-medium text-center">{t('groupValue.deals')}</th>
                <th className="px-4 py-3 font-medium text-right">{t('groupValue.amountLabel')}</th>
                <th className="px-3 py-3 w-10" />
              </tr>
            </thead>
            <tbody>
              {pending.map((row, idx) => (
                <tr key={row.localId} className="border-b border-gray-50">
                  <td className="px-4 py-2.5 text-gray-400 text-xs">{idx + 1}</td>
                  <td className="px-4 py-2.5 text-center text-gray-700">{row.meetings_1on1}</td>
                  <td className="px-4 py-2.5 text-center text-gray-700">{row.referrals}</td>
                  <td className="px-4 py-2.5 text-center text-gray-700">{row.closed_deals}</td>
                  <td className="px-4 py-2.5 text-right text-gray-700">₪{row.deal_amount.toLocaleString()}</td>
                  <td className="px-3 py-2.5">
                    <button onClick={() => removeRow(row.localId)} className="p-1 rounded hover:bg-red-50 text-gray-300 hover:text-red-400">
                      <X size={13} />
                    </button>
                  </td>
                </tr>
              ))}
              {/* ИТОГО row */}
              <tr className="bg-gray-50 text-sm font-semibold text-gray-900 border-t border-gray-100">
                <td className="px-4 py-3 text-xs text-gray-500 uppercase tracking-wide">{t('groupValue.total')}</td>
                <td className="px-4 py-3 text-center">{pt.meetings_1on1}</td>
                <td className="px-4 py-3 text-center">{pt.referrals}</td>
                <td className="px-4 py-3 text-center">{pt.closed_deals}</td>
                <td className="px-4 py-3 text-right">₪{pt.deal_amount.toLocaleString()}</td>
                <td />
              </tr>
            </tbody>
          </table>
          <div className="p-4 border-t border-gray-100">
            <button onClick={openModal} disabled={!meetingDate || !pending.length}
              className="w-full py-3 rounded-xl text-white text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-2"
              style={{ background: RED }}>
              {t('groupValue.calculateSave')}
            </button>
          </div>
        </div>
      )}

      {/* Yearly totals table */}
      {yearly && (() => {
        const hasData = (t: StatTotals) => (t.total_1on1 || t.total_referrals || t.total_deals || t.total_amount) > 0
        const rows: { label: string; t: StatTotals }[] = [
          { label: yearly.current_year.label, t: yearly.current_year },
          { label: yearly.prev_year.label, t: yearly.prev_year },
          { label: yearly.prev_prev_year.label, t: yearly.prev_prev_year },
        ].filter(row => hasData(row.t))
        rows.push({ label: t('ui.allTimeRow'), t: yearly })
        return (
          <div className="bg-white rounded-2xl shadow-sm overflow-x-auto">
            <div className="px-5 py-4 border-b border-gray-100">
              <h2 className="font-semibold text-gray-800">{t('ui.yearlyTotals')}</h2>
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 text-xs text-gray-400 uppercase tracking-wider">
                  <th className="px-4 py-3 font-medium text-left">{t('ui.metric')}</th>
                  <th className="px-4 py-3 font-medium text-center">{t('groupValue.oneOnOne')}</th>
                  <th className="px-4 py-3 font-medium text-center">{t('groupValue.referrals')}</th>
                  <th className="px-4 py-3 font-medium text-center">{t('groupValue.deals')}</th>
                  <th className="px-4 py-3 font-medium text-right">{t('groupValue.amountLabel')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.label} className="border-b border-gray-50">
                    <td className="px-4 py-3 font-medium text-gray-900">{row.label}</td>
                    <td className="px-4 py-3 text-center text-gray-600">{row.t.total_1on1 || 0}</td>
                    <td className="px-4 py-3 text-center text-gray-600">{row.t.total_referrals || 0}</td>
                    <td className="px-4 py-3 text-center text-gray-600">{row.t.total_deals || 0}</td>
                    <td className="px-4 py-3 text-right font-medium text-gray-700">₪{(row.t.total_amount || 0).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      })()}

      {/* History table */}
      {history.length > 0 && (
        <div className="bg-white rounded-2xl shadow-sm overflow-x-auto">
          <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
            <h2 className="font-semibold text-gray-800">{t('groupValue.history')}</h2>
            {history.length > 4 && (
              <button onClick={() => setHistoryExpanded(v => !v)} className="text-xs font-medium text-gray-500 hover:text-gray-700">
                {historyExpanded ? t('ui.collapse') : t('ui.showAll', { n: history.length })}
              </button>
            )}
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-xs text-gray-400 uppercase tracking-wider">
                <th className="px-4 py-3 font-medium text-left">{t('common.date')}</th>
                <th className="px-4 py-3 font-medium text-center">{t('groupValue.oneOnOne')}</th>
                <th className="px-4 py-3 font-medium text-center">{t('groupValue.referrals')}</th>
                <th className="px-4 py-3 font-medium text-center">{t('groupValue.deals')}</th>
                <th className="px-4 py-3 font-medium text-right">{t('groupValue.amountLabel')}</th>
                <th className="px-3 py-3 w-10" />
              </tr>
            </thead>
            <tbody>
              {(historyExpanded ? history : history.slice(0, 4)).map(e => (
                <tr key={e.id} className="border-b border-gray-50 hover:bg-gray-50/50">
                  <td className="px-4 py-3 font-medium text-gray-900">{e.meeting_date}</td>
                  <td className="px-4 py-3 text-center text-gray-600">{e.meetings_1on1}</td>
                  <td className="px-4 py-3 text-center text-gray-600">{e.referrals}</td>
                  <td className="px-4 py-3 text-center text-gray-600">{e.closed_deals}</td>
                  <td className="px-4 py-3 text-right font-medium text-gray-700">₪{e.deal_amount.toLocaleString()}</td>
                  <td className="px-3 py-3">
                    {!ro && <button onClick={() => deleteHistoryEntry(e.id)} className="p-1 rounded hover:bg-red-50 text-gray-300 hover:text-red-400">
                      <Trash2 size={13} />
                    </button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Save modal */}
      <AnimatePresence>
        {showModal && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
            onClick={() => setShowModal(false)}>
            <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
              className="bg-white rounded-2xl p-6 max-w-sm w-full shadow-xl" onClick={e => e.stopPropagation()}>
              <div className="text-center mb-5">
                <div className="text-4xl mb-2">🎉</div>
                <h3 className="text-lg font-bold text-gray-900">{t('groupValue.meetingSummary')}</h3>
                <p className="text-sm text-gray-500 mt-1">{meetingDate}</p>
              </div>
              <div className="grid grid-cols-2 gap-3 mb-4">
                {[
                  { label: t('groupValue.oneOnOne'),  value: pt.meetings_1on1 },
                  { label: t('groupValue.referrals'), value: pt.referrals },
                  { label: t('groupValue.deals'),     value: pt.closed_deals },
                  { label: t('groupValue.amount'),    value: `₪${pt.deal_amount.toLocaleString()}` },
                ].map(c => (
                  <div key={c.label} className="text-center p-3 bg-gray-50 rounded-xl">
                    <p className="text-xl font-bold text-gray-900">{c.value}</p>
                    <p className="text-xs text-gray-400 mt-0.5">{c.label}</p>
                  </div>
                ))}
              </div>
              <p className="text-xs text-gray-400 text-center mb-4">{t('groupValue.reportCopied')}</p>
              <div className="flex gap-2">
                <button onClick={confirmSave} disabled={saving}
                  className="flex-1 py-2.5 rounded-xl text-white text-sm font-semibold disabled:opacity-50"
                  style={{ background: RED }}>
                  {saving ? t('common.saving') : t('groupValue.saveCopy')}
                </button>
                <button onClick={() => setShowModal(false)}
                  className="px-5 py-2.5 rounded-xl bg-gray-100 text-gray-700 text-sm font-medium">
                  {t('common.cancel')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ─── Presentations Section ───────────────────────────────────────────────────

// Calendar week starts on Sunday: column 0 = Sunday ... column 6 = Saturday (Date.getDay() order).
const MEETING_DOW = 1 // Monday
const ucFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
function weekdayShortNames(lang: string): string[] {
  const f = new Intl.DateTimeFormat(lang, { weekday: 'short' })
  return Array.from({ length: 7 }, (_, i) => ucFirst(f.format(new Date(2023, 0, 1 + i)))) // 1 Jan 2023 was a Sunday
}
function monthName(lang: string, month: number, year: number): string {
  return ucFirst(new Intl.DateTimeFormat(lang, { month: 'long' }).format(new Date(year, month, 1)))
}

function presDateStr(d: Date): string {
  return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getFullYear()).slice(2)}`
}

function parsePresentationDate(str: string): Date | null {
  if (!str) return null
  const p = str.split('/')
  if (p.length < 3) return null
  return new Date(2000 + parseInt(p[2]), parseInt(p[1]) - 1, parseInt(p[0]))
}

interface PresEditModalProps {
  date: string
  members: Member[]
  item: Presentation | null
  onSave: (date: string, data: { member_id: number | null; member_name: string; notes: string }) => Promise<void>
  onClose: () => void
}

function PresEditModal({ date, members, item, onSave, onClose }: PresEditModalProps) {
  const { t } = useTranslation()
  const [memberId, setMemberId] = useState<string>(item?.member_id != null ? String(item.member_id) : '')
  const [notes, setNotes] = useState(item?.notes ?? '')
  const [saving, setSaving] = useState(false)

  const selectedMember = members.find(m => m.id === Number(memberId))

  const save = async () => {
    setSaving(true)
    try {
      await onSave(date, {
        member_id: memberId !== '' ? Number(memberId) : null,
        member_name: selectedMember?.name ?? '',
        notes,
      })
    } finally { setSaving(false) }
  }

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <motion.div initial={{ scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.9, opacity: 0 }}
        className="bg-white rounded-2xl p-6 max-w-sm w-full shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-semibold text-gray-900">📅 {date}</h3>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400"><X size={16} /></button>
        </div>
        <div className="space-y-3 mb-4">
          <div>
            <label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.presenter')}</label>
            <select value={memberId} onChange={e => setMemberId(e.target.value)}
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400">
              <option value="">{t('ui.notAssigned')}</option>
              {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.notes')}</label>
            <input value={notes} onChange={e => setNotes(e.target.value)}
              placeholder={t('ui.notesPlaceholder')}
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400" />
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={save} disabled={saving}
            className="flex-1 py-2.5 rounded-xl text-white text-sm font-medium disabled:opacity-50" style={{ background: RED }}>
            {saving ? <Loader2 size={14} className="animate-spin mx-auto" /> : t('common.save')}
          </button>
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl bg-gray-100 text-gray-700 text-sm font-medium">
            {t('common.cancel')}
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}

function PresentationsSection() {
  const ro = useRO()
  const { t, i18n } = useTranslation()
  const dayNames = useMemo(() => weekdayShortNames(i18n.language), [i18n.language])
  const [items, setItems] = useState<Presentation[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [loading, setLoading] = useState(true)
  const [viewYear, setViewYear] = useState(() => new Date().getFullYear())
  const [viewMonth, setViewMonth] = useState(() => new Date().getMonth())
  const [editingDate, setEditingDate] = useState<string | null>(null)
  const [nextMeeting, setNextMeeting] = useState('')

  useEffect(() => {
    Promise.all([
      api('/api/presentations').then(r => r.json()),
      api('/api/members?active=true').then(r => r.json()),
      api('/api/settings/next-meeting').then(r => r.json()),
    ]).then(([p, m, s]) => {
      setItems(p); setMembers(m); setNextMeeting(s.date || ''); setLoading(false)
    })
  }, [])

  const presMap = useMemo(() => {
    const map: Record<string, Presentation> = {}
    for (const p of items) map[p.meeting_date] = p
    return map
  }, [items])

  const memberMap = useMemo(() => {
    const map: Record<number, Member> = {}
    for (const m of members) map[m.id] = m
    return map
  }, [members])

  const calendarCells = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1)
    const dow = firstDay.getDay() // 0=Sun..6=Sat — the grid starts on Sunday, so this is the offset
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
    const cells: (Date | null)[] = []
    for (let i = 0; i < dow; i++) cells.push(null)
    for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(viewYear, viewMonth, d))
    while (cells.length % 7 !== 0) cells.push(null)
    return cells
  }, [viewYear, viewMonth])

  const today = useMemo(() => { const d = new Date(); d.setHours(0,0,0,0); return d }, [])
  const nextMeetingDate = useMemo(() => parsePresentationDate(nextMeeting), [nextMeeting])

  const prevMonth = () => {
    if (viewMonth === 0) { setViewYear(y => y - 1); setViewMonth(11) }
    else setViewMonth(m => m - 1)
  }
  const nextMonthFn = () => {
    if (viewMonth === 11) { setViewYear(y => y + 1); setViewMonth(0) }
    else setViewMonth(m => m + 1)
  }

  const editingItem = editingDate ? (presMap[editingDate] ?? null) : null

  const handleSave = async (date: string, data: { member_id: number | null; member_name: string; notes: string }) => {
    const encoded = date.replace(/\//g, '-')
    const r = await api(`/api/presentations/${encoded}`, { method: 'PUT', body: JSON.stringify(data) })
    const { item } = await r.json()
    setItems(prev => {
      const idx = prev.findIndex(p => p.meeting_date === date)
      if (idx >= 0) { const next = [...prev]; next[idx] = item; return next }
      return [...prev, item]
    })
    setEditingDate(null)
  }

  if (loading) return <div className="flex justify-center py-20"><Loader2 size={24} className="animate-spin text-gray-300" /></div>

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold text-gray-900">{t('ui.presentationsTitle')}</h1>

      <div className="bg-white rounded-2xl shadow-sm overflow-hidden">
        {/* Month navigation */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-gray-100">
          <button onClick={prevMonth} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500">
            <NavChevron dir="prev" size={18} />
          </button>
          <span className="font-semibold text-gray-800">{monthName(i18n.language, viewMonth, viewYear)} {viewYear}</span>
          <button onClick={nextMonthFn} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-500">
            <NavChevron dir="next" size={18} />
          </button>
        </div>

        {/* Day-of-week headers */}
        <div className="grid grid-cols-7 border-b border-gray-100">
          {dayNames.map((d, i) => (
            <div key={i} className={cn('text-center text-xs font-semibold py-2', i === MEETING_DOW ? 'text-red-500' : 'text-gray-400')}>
              {d}
            </div>
          ))}
        </div>

        {/* Calendar grid */}
        <div className="grid grid-cols-7">
          {calendarCells.map((day, idx) => {
            if (!day) {
              return <div key={idx} className="h-20 border-b border-r border-gray-50 bg-gray-50/40 last:border-r-0" />
            }

            const isMonday = day.getDay() === MEETING_DOW
            const dateStr = presDateStr(day)
            const pres = presMap[dateStr]
            const member = pres?.member_id != null ? memberMap[pres.member_id] : null
            const isNextMeeting = nextMeetingDate != null && day.getTime() === nextMeetingDate.getTime()
            const isToday = day.getTime() === today.getTime()
            const isPast = day.getTime() < today.getTime()
            const isLastCol = (idx % 7) === 6

            if (!isMonday) {
              return (
                <div key={idx} className={cn(
                  'h-20 border-b border-r border-gray-50 p-1.5',
                  isLastCol && 'border-r-0',
                  isPast ? 'bg-gray-50/30' : 'bg-white',
                )}>
                  <span className="text-xs text-gray-200">{day.getDate()}</span>
                </div>
              )
            }

            // Monday — meeting day cell
            return (
              <div key={idx} onClick={() => { if (!ro) setEditingDate(dateStr) }}
                className={cn(
                  'h-20 border-b border-r border-gray-100 p-1.5 cursor-pointer transition-colors select-none',
                  isLastCol && 'border-r-0',
                  isNextMeeting
                    ? 'ring-2 ring-inset ring-red-500 bg-red-50/60'
                    : isPast ? 'bg-gray-50 hover:bg-gray-100' : 'bg-white hover:bg-blue-50/40',
                )}>
                {/* Date number */}
                <div className="flex items-center justify-end mb-1">
                  <span className={cn(
                    'text-xs font-bold w-5 h-5 flex items-center justify-center rounded-full',
                    isToday ? 'bg-red-500 text-white' : isNextMeeting ? 'text-red-600' : 'text-gray-500',
                  )}>{day.getDate()}</span>
                </div>

                {/* Presenter */}
                {pres?.member_name ? (
                  <div className="flex flex-col items-center gap-0.5">
                    {member
                      ? <Avatar member={member} size={28} />
                      : (
                        <div className="w-7 h-7 rounded-full bg-gray-300 flex items-center justify-center text-[11px] font-bold text-gray-600">
                          {pres.member_name.charAt(0)}
                        </div>
                      )
                    }
                    <span className="text-[10px] text-gray-600 font-medium truncate w-full text-center leading-tight px-0.5">
                      {pres.member_name.split(' ')[0]}
                    </span>
                  </div>
                ) : (
                  <div className="flex items-center justify-center mt-1">
                    <span className="text-gray-300 text-base">—</span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <AnimatePresence>
        {editingDate && (
          <PresEditModal
            date={editingDate}
            members={members}
            item={editingItem}
            onSave={handleSave}
            onClose={() => setEditingDate(null)}
          />
        )}
      </AnimatePresence>
    </div>
  )
}

// ─── Group settings ──────────────────────────────────────────────────────────

interface GroupInfo {
  id: number; name: string; address: string; waze_url: string; zoom_url: string; payment_url: string
  payment_amount: number | null; meeting_weekday: number | null; meeting_time: string | null
  meeting_type: 'offline' | 'zoom'; default_language: 'ru' | 'en' | 'he'; facebook_url: string; mail_names: string; prefill_guest_form: number
  next_meeting: string; schedule_set: boolean
}

function GroupSettingsSection() {
  const ro = useRO()
  const { t, i18n } = useTranslation()
  const { reload: reloadGroups } = useGroups()
  const [g, setG] = useState<GroupInfo | null>(null)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const dayNames = useMemo(() => Array.from({ length: 7 }, (_, i) =>
    ucFirst(new Intl.DateTimeFormat(i18n.language, { weekday: 'long' }).format(new Date(2023, 0, 1 + i)))), [i18n.language])

  useEffect(() => {
    api('/api/group').then(r => r.json()).then(setG)
  }, [])

  if (!g) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-gray-400" /></div>

  const set = (patch: Partial<GroupInfo>) => setG(prev => prev ? { ...prev, ...patch } : prev)
  const save = async () => {
    setSaving(true); setMsg(null)
    try {
      const r = await api('/api/group', { method: 'PUT', body: JSON.stringify({
        name: g.name, meeting_type: g.meeting_type, default_language: g.default_language, facebook_url: g.facebook_url,
        mail_names: g.mail_names, prefill_guest_form: g.prefill_guest_form,
        address: g.address, waze_url: g.waze_url, zoom_url: g.zoom_url, payment_url: g.payment_url,
        payment_amount: g.payment_amount ?? '', meeting_weekday: g.meeting_weekday ?? '', meeting_time: g.meeting_time ?? '',
      }) })
      const d = await r.json()
      if (r.ok) { setG(prev => prev ? { ...prev, ...d.group, next_meeting: d.next_meeting, schedule_set: d.group.meeting_weekday !== null } : prev); setMsg({ ok: true, text: t('ui.saved') }); reloadGroups() }
      else setMsg({ ok: false, text: d.error || 'Error' })
    } finally { setSaving(false) }
  }

  const input = 'w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400'
  const label = 'text-xs font-medium text-gray-500 block mb-1'
  return (
    <div className="space-y-5 max-w-2xl">
      <h1 className="text-2xl font-bold text-gray-900">{t('ui.groupSettings')}</h1>
      {OWNER_PAGE && <ReadinessPanel />}
      {OWNER_PAGE && <TestModePanel />}
      {OWNER_PAGE && <ChapterHint />}

      <fieldset disabled={ro} className="space-y-5 min-w-0 border-0 p-0 m-0">
      <div className="bg-white rounded-2xl p-5 shadow-sm space-y-4">
        <div>
          <label className={label}>{t('ui.groupName')}</label>
          <input value={g.name} onChange={e => set({ name: e.target.value })} className={input} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={label}>{t('ui.defaultLanguage')}</label>
            <select value={g.default_language} onChange={e => set({ default_language: e.target.value as GroupInfo['default_language'] })} className={input}>
              <option value="ru">Русский</option><option value="en">English</option><option value="he">עברית</option>
            </select>
            <p className="text-xs text-gray-400 mt-1">{t('ui.defaultLanguageHint')}</p>
          </div>
          <div>
            <label className={label}>{t('ui.meetingFormat')}</label>
            <select value={g.meeting_type} onChange={e => set({ meeting_type: e.target.value as GroupInfo['meeting_type'] })} className={input}>
              <option value="offline">{t('ui.offline')}</option><option value="zoom">Zoom</option>
            </select>
          </div>
        </div>
        <div>
          <label className={label}>{t('ui.facebookLink')}</label>
          <input value={g.facebook_url} onChange={e => set({ facebook_url: e.target.value })} dir="ltr" placeholder="https://facebook.com/…" className={cn(input, LTR_INPUT)} />
        </div>
        <div>
          <label className={label}>{t('ui.mailNames')}</label>
          <input value={g.mail_names} onChange={e => set({ mail_names: e.target.value })} className={input} />
          <p className="text-xs text-gray-400 mt-1">{t('ui.mailNamesHint')}</p>
        </div>
        <div>
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input type="checkbox" checked={!!g.prefill_guest_form} onChange={e => set({ prefill_guest_form: e.target.checked ? 1 : 0 })} />
            {t('ui.prefillForm')}
          </label>
          <p className="text-xs text-gray-400 mt-1">{t('ui.prefillFormHint')}</p>
        </div>
      </div>

      <div className="bg-white rounded-2xl p-5 shadow-sm space-y-4">
        <p className="text-sm font-semibold text-gray-700">{t('ui.groupMeeting')}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className={label}>{t('ui.meetingWeekday')}</label>
            <select value={g.meeting_weekday ?? ''} onChange={e => set({ meeting_weekday: e.target.value === '' ? null : Number(e.target.value) })} className={input}>
              <option value="">—</option>
              {dayNames.map((n, i) => <option key={i} value={i}>{n}</option>)}
            </select>
          </div>
          <div>
            <label className={label}>{t('ui.meetingTime')}</label>
            <input type="time" value={g.meeting_time ?? ''} onChange={e => set({ meeting_time: e.target.value || null })} dir="ltr" className={cn(input, LTR_INPUT)} />
          </div>
        </div>
        <p className="text-xs text-gray-500">
          {g.meeting_weekday === null ? t('ui.noWeekdayHint') : <>{t('ui.nextMeeting')}: <span dir="ltr" className="font-semibold text-gray-800">{g.next_meeting}</span></>}
        </p>
        <div>
          <label className={label}>{t('ui.meetingAddress')}</label>
          <input value={g.address} onChange={e => set({ address: e.target.value })} className={input} />
        </div>
        <div>
          <label className={label}>{t('ui.wazeLink')}</label>
          <input value={g.waze_url} onChange={e => set({ waze_url: e.target.value })} dir="ltr" placeholder="https://waze.com/ul/…" className={cn(input, LTR_INPUT)} />
        </div>
        <div>
          <label className={label}>{t('ui.zoomLink')}</label>
          <input value={g.zoom_url} onChange={e => set({ zoom_url: e.target.value })} dir="ltr" placeholder="https://zoom.us/j/…" className={cn(input, LTR_INPUT)} />
        </div>
      </div>

      <div className="bg-white rounded-2xl p-5 shadow-sm space-y-4">
        <p className="text-sm font-semibold text-gray-700">{t('ui.groupPayment')}</p>
        <div>
          <label className={label}>{t('ui.paymentLink')}</label>
          <input value={g.payment_url} onChange={e => set({ payment_url: e.target.value })} dir="ltr" placeholder="https://…" className={cn(input, LTR_INPUT)} />
          <p className="text-xs text-gray-400 mt-1">{t('ui.paymentEmptyHint')}</p>
        </div>
        <div className="sm:w-48">
          <label className={label}>{t('ui.paymentAmount')}</label>
          <input value={g.payment_amount ?? ''} inputMode="numeric" dir="ltr"
            onChange={e => set({ payment_amount: e.target.value === '' ? null : Number(e.target.value.replace(/\D/g, '')) })} className={cn(input, LTR_INPUT)} />
        </div>
      </div>
      </fieldset>

      {!ro && <div className="flex items-center gap-3">
        <button onClick={save} disabled={saving}
          className="px-5 py-2.5 rounded-xl text-white text-sm font-semibold disabled:opacity-50 flex items-center gap-2" style={{ background: RED }}>
          {saving && <Loader2 size={14} className="animate-spin" />} {t('ui.save')}
        </button>
        {msg && <span className={cn('text-sm', msg.ok ? 'text-green-600' : 'text-red-600')}>{msg.text}</span>}
      </div>}

      <GroupPasswordPanel />
      {OWNER_PAGE && <PasswordsPanel />}

      {OWNER_PAGE && <ImportPanel kind="members" />}
      {OWNER_PAGE && <ImportPanel kind="guests" />}
    </div>
  )
}

// ─── Connecting a group: selector, create form, readiness checklist, import ────────────────────────

const TIMEZONES = ['Asia/Jerusalem', 'Europe/Kyiv', 'Europe/Moscow', 'Europe/London', 'America/New_York', 'UTC']

// The group's name is always visible. In the owner panel the bar says so loudly and has the way back to the groups.
function GroupBar() {
  const { t } = useTranslation()
  const { current, owner, back } = useGroups()
  if (!current) return null
  const setup = owner && current.status === 'setup'
  return (
    <div className={cn('flex items-center gap-2 px-4 py-2 text-sm font-semibold', owner ? 'bg-indigo-700 text-white' : 'bg-gray-800 text-white')}>
      <span className="truncate">{owner ? `${t('ui.ownerMode')}: ` : `${t('ui.groupLabel')}: `}{current.name}</span>
      {setup && <span className="px-2 py-0.5 rounded-full bg-amber-300 text-amber-950 text-xs flex-shrink-0">{t('ui.statusSetup')} — {t('ui.setupNotRunning')}</span>}
      {owner && <button onClick={back} className="ml-auto flex-shrink-0 px-3 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-xs">{t('ui.backToGroups')}</button>}
    </div>
  )
}

interface ChapterPrefill { name: string; slug: string; language: string; meeting_weekday: number | null; meeting_time: string | null; meeting_type: string | null; mail_names: string }

// `chapter` = a row of the directory: the form starts filled in (the owner checks and may change everything).
function CreateGroupModal({ onClose, onCreated, chapter }: { onClose: () => void; onCreated: (id: number, wahaError: string) => void; chapter?: { id: number; prefill: ChapterPrefill } }) {
  const { t, i18n } = useTranslation()
  const pf = chapter?.prefill
  const [f, setF] = useState({ name: pf?.name ?? '', slug: pf?.slug ?? '', timezone: 'Asia/Jerusalem', language: pf?.language ?? 'he',
    meeting_weekday: pf?.meeting_weekday != null ? String(pf.meeting_weekday) : '', meeting_time: pf?.meeting_time ?? '', meeting_type: pf?.meeting_type ?? '', mail_names: pf?.mail_names ?? '' })
  const dayNames = useMemo(() => Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(i18n.language, { weekday: 'long' }).format(new Date(2023, 0, 1 + i))), [i18n.language])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const input = 'w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400'
  const submit = async () => {
    setBusy(true); setErr('')
    try {
      const payload = chapter ? { ...f, directory_id: chapter.id } : { name: f.name, slug: f.slug, timezone: f.timezone, language: f.language }
      const r = await api('/api/owner/groups', { method: 'POST', body: JSON.stringify(payload) })
      const d = await r.json()
      if (!r.ok) setErr(d.error || 'Error')
      else onCreated(d.group.id, d.wahaError || '')
    } finally { setBusy(false) }
  }
  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl p-5 w-full max-w-md space-y-3" onClick={e => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-gray-900">{t('ui.createGroup')}</h2>
        <div><label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.groupName')}</label>
          <input value={f.name} onChange={e => setF({ ...f, name: e.target.value })} className={input} autoFocus /></div>
        <div><label className="text-xs font-medium text-gray-500 block mb-1">Slug</label>
          <input value={f.slug} onChange={e => setF({ ...f, slug: e.target.value.toLowerCase() })} dir="ltr" placeholder="rishon-north" className={cn(input, LTR_INPUT)} />
          <p className="text-xs text-gray-400 mt-1">{t('ui.slugHint')}</p></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.timezone')}</label>
            <select value={f.timezone} onChange={e => setF({ ...f, timezone: e.target.value })} className={input}>
              {TIMEZONES.map(z => <option key={z}>{z}</option>)}</select></div>
          <div><label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.defaultLanguage')}</label>
            <select value={f.language} onChange={e => setF({ ...f, language: e.target.value })} className={input}>
              <option value="he">עברית</option><option value="ru">Русский</option><option value="en">English</option></select></div>
        </div>
        {chapter && <>
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2"><label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.meetingWeekday')}</label>
              <select value={f.meeting_weekday} onChange={e => setF({ ...f, meeting_weekday: e.target.value })} className={input}>
                <option value="">—</option>{dayNames.map((n, i) => <option key={i} value={i}>{n}</option>)}</select></div>
            <div><label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.meetingTime')}</label>
              <input type="time" value={f.meeting_time} onChange={e => setF({ ...f, meeting_time: e.target.value })} dir="ltr" className={cn(input, LTR_INPUT)} /></div>
          </div>
          <div><label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.meetingFormat')}</label>
            <select value={f.meeting_type} onChange={e => setF({ ...f, meeting_type: e.target.value })} className={input}>
              <option value="">—</option><option value="offline">{t('ui.offline')}</option><option value="zoom">Zoom</option></select></div>
          <div><label className="text-xs font-medium text-gray-500 block mb-1">{t('ui.mailNames')}</label>
            <input value={f.mail_names} onChange={e => setF({ ...f, mail_names: e.target.value })} className={input} />
            <p className="text-xs text-gray-400 mt-1">{t('ui.mailNamesHint')}</p></div>
          <p className="text-xs text-gray-500">{t('ui.dirCheckHint')}</p>
        </>}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex gap-2 justify-end pt-1">
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-sm text-gray-600 hover:bg-gray-100">{t('ui.cgCancel')}</button>
          <button onClick={submit} disabled={busy || !f.name.trim() || !f.slug.trim()}
            className="px-4 py-2 rounded-xl text-white text-sm font-semibold disabled:opacity-50 flex items-center gap-2" style={{ background: RED }}>
            {busy && <Loader2 size={14} className="animate-spin" />} {t('ui.createGroup')}
          </button>
        </div>
      </div>
    </div>
  )
}

interface Readiness { items: { key: string; ok: boolean; detail?: string }[]; optional: { guest_history: number; payment: boolean }; ready: boolean; missing: string[] }

// Test mode of a group (owner only): every message of the group (BNI Connect letters, passwords) goes to the test phone.
function TestModePanel() {
  const { t } = useTranslation()
  const { current } = useGroups()
  const [on, setOn] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const gid = current?.id
  useEffect(() => {
    if (!gid) return
    api('/api/owner/groups').then(r => r.json()).then((l: { id: number; test_mode: number }[]) => { const g = l.find(x => x.id === gid); if (g) setOn(!!g.test_mode) }).catch(() => {})
  }, [gid])
  if (!current || on === null) return null
  const toggle = async () => {
    const next = !on
    if (!next && !window.confirm(t('ui.testModeOffConfirm', { name: current.name }))) return
    setBusy(true)
    const r = await api(`/api/owner/groups/${gid}/test-mode`, { method: 'POST', body: JSON.stringify({ test_mode: next }) })
    if (r.ok) setOn(next)
    setBusy(false)
  }
  return (
    <div className={cn('rounded-2xl p-4 shadow-sm flex items-center gap-3 flex-wrap', on ? 'bg-amber-50 border border-amber-200' : 'bg-white')}>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-gray-800">{t('ui.testMode')}: {on ? t('ui.testModeOn') : t('ui.testModeOff')}</p>
        <p className="text-xs text-gray-500 mt-0.5">{on ? t('ui.testModeOnHint') : t('ui.testModeOffHint')}</p>
      </div>
      <button onClick={toggle} disabled={busy} className="text-xs px-4 py-2 rounded-xl font-medium disabled:opacity-50 bg-gray-100 hover:bg-gray-200">
        {on ? t('ui.testModeTurnOff') : t('ui.testModeTurnOn')}
      </button>
    </div>
  )
}

function ReadinessPanel() {
  const { t } = useTranslation()
  const { current, reload } = useGroups()
  const [r, setR] = useState<Readiness | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [connect, setConnect] = useState(false)
  const gid = current?.id
  const load = useCallback(() => gid ? api(`/api/owner/groups/${gid}/readiness`).then(x => x.json()).then(setR).catch(() => {}) : Promise.resolve(), [gid])
  useEffect(() => { load(); const id = setInterval(load, 15_000); return () => clearInterval(id) }, [load])
  if (!current || !r) return null

  const setStatus = async (status: 'active' | 'setup') => {
    setBusy(true); setMsg('')
    try {
      const res = await api(`/api/owner/groups/${gid}/status`, { method: 'POST', body: JSON.stringify({ status }) })
      const d = await res.json()
      if (!res.ok) setMsg(`${t('ui.activateRefused')}: ${(d.missing || []).map((k: string) => t(`ui.rd_${k}`)).join(', ') || d.error}`)
      await reload(); await load()
    } finally { setBusy(false) }
  }
  const createSession = async () => {
    setMsg('')
    const res = await api(`/api/owner/groups/${gid}/waha-session`, { method: 'POST', body: '{}' })
    if (!res.ok) setMsg((await res.json()).error || 'Error')
    await load()
  }

  if (current.status === 'active') {
    return (
      <div className="bg-white rounded-2xl p-4 shadow-sm flex items-center gap-3 flex-wrap">
        <span className="text-sm text-green-700 font-semibold flex items-center gap-1.5"><CheckCircle2 size={16} /> {t('ui.statusActive')}</span>
        <button onClick={() => { if (confirm(t('ui.backToSetupConfirm'))) setStatus('setup') }} disabled={busy}
          className="ml-auto text-xs text-gray-500 hover:text-red-600 underline">{t('ui.backToSetup')}</button>
        {msg && <p className="w-full text-sm text-red-600">{msg}</p>}
      </div>
    )
  }
  const wa = r.items.find(i => i.key === 'whatsapp')
  return (
    <div className="bg-white rounded-2xl p-5 shadow-sm space-y-3 border-2 border-amber-300">
      <p className="text-sm font-semibold text-gray-800">{t('ui.readyTitle')}</p>
      <p className="text-xs text-gray-500">{t('ui.readyHint')}</p>
      <ul className="space-y-1.5">
        {r.items.map(i => (
          <li key={i.key} className="flex items-center gap-2 text-sm">
            <span className={cn('w-5 h-5 rounded-full flex items-center justify-center text-white text-xs flex-shrink-0', i.ok ? 'bg-green-500' : 'bg-gray-300')}>{i.ok ? '✓' : ''}</span>
            <span className={i.ok ? 'text-gray-700' : 'text-gray-900 font-medium'}>{t(`ui.rd_${i.key}`)}</span>
            {i.key === 'whatsapp' && !i.ok && (
              <span className="flex items-center gap-2 ml-auto flex-shrink-0">
                <span className="text-xs text-gray-400" dir="ltr">{i.detail}</span>
                {i.detail === 'NOT_FOUND'
                  ? <button onClick={createSession} className="text-xs px-2 py-1 rounded-lg bg-gray-100 hover:bg-gray-200">{t('ui.createSession')}</button>
                  : <button onClick={() => setConnect(true)} className="text-xs px-2 py-1 rounded-lg bg-gray-100 hover:bg-gray-200">{t('ui.connectWhatsapp')}</button>}
              </span>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-gray-400">
        {t('ui.readyOptional')}: {t('ui.rd_history')} — {r.optional.guest_history}; {t('ui.rd_payment')} — {r.optional.payment ? t('ui.yesWord') : t('ui.noWord')}
      </p>
      <div className="flex items-center gap-3 flex-wrap">
        <button onClick={() => setStatus('active')} disabled={busy || !r.ready}
          className="px-5 py-2.5 rounded-xl text-white text-sm font-semibold disabled:opacity-40 flex items-center gap-2" style={{ background: RED }}>
          {busy && <Loader2 size={14} className="animate-spin" />} {t('ui.activateGroup')}
        </button>
        {!r.ready && <span className="text-xs text-gray-500">{t('ui.activateDisabled')}</span>}
        {msg && <span className="text-sm text-red-600">{msg}</span>}
      </div>
      {connect && <WahaConnectModal onClose={() => { setConnect(false); load() }} onConnected={() => { load() }} />}
      {wa && null}
    </div>
  )
}

interface ImportResult {
  kind: string; created?: number; reportCsv: string
  counts: { ok: number; duplicate: number; error: number; repeat: number; total: number }
  rows: { line: number; status: 'ok' | 'duplicate' | 'error'; reasons: { code: string; msg: string }[]; notes?: { msg: string }[]; data: { name: string; phone: string } }[]
}

function ImportPanel({ kind }: { kind: 'members' | 'guests' }) {
  const { t } = useTranslation()
  const { current } = useGroups()
  const [file, setFile] = useState<File | null>(null)
  const [res, setRes] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const send = async (f: File, commit: boolean) => {
    setBusy(true); setErr('')
    try {
      const fd = new FormData(); fd.append('file', f); if (commit) fd.append('commit', '1')
      const token = localStorage.getItem(TOKEN_KEY)
      const r = await fetch(`/api/owner/groups/${current?.id}/import/${kind}`, { method: 'POST', body: fd, headers: token ? { Authorization: `Bearer ${token}` } : {} })
      const d = await r.json()
      if (!r.ok) { setErr(d.error || 'Error'); setRes(null) } else setRes(d)
    } catch { setErr('Error') } finally { setBusy(false) }
  }
  const report = () => {
    if (!res) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([res.reportCsv], { type: 'text/csv;charset=utf-8' }))
    a.download = `import-${kind}-report.csv`; a.click(); URL.revokeObjectURL(a.href)
  }
  const bad = res ? res.rows.filter(r => r.status !== 'ok') : []
  return (
    <div className="bg-white rounded-2xl p-5 shadow-sm space-y-3">
      <p className="text-sm font-semibold text-gray-700">{t(kind === 'members' ? 'ui.importMembers' : 'ui.importGuests')}</p>
      <p className="text-xs text-gray-500">{t(kind === 'members' ? 'ui.importMembersHint' : 'ui.importGuestsHint')}</p>
      <input ref={inputRef} type="file" accept=".csv,.xlsx" className="text-sm"
        onChange={e => { const f = e.target.files?.[0] || null; setFile(f); setRes(null); if (f) send(f, false) }} />
      {busy && <Loader2 size={16} className="animate-spin text-gray-400" />}
      {err && <p className="text-sm text-red-600">{err}</p>}
      {res && (
        <div className="space-y-2">
          <p className="text-sm">
            {res.created !== undefined
              ? <span className="text-green-700 font-semibold">{t('ui.importCreated')}: {res.created}</span>
              : <span className="text-gray-700 font-semibold">{t('ui.importPreview')}</span>}
            {' · '}{t('ui.importOk')}: {res.counts.ok} · {t('ui.importDup')}: {res.counts.duplicate} · {t('ui.importErr')}: {res.counts.error}
            {kind === 'guests' && res.counts.repeat > 0 && <> · {t('ui.importRepeat')}: {res.counts.repeat}</>}
          </p>
          {bad.length > 0 && (
            <div className="max-h-56 overflow-auto border border-gray-100 rounded-xl">
              <table className="w-full text-xs">
                <tbody>
                  {bad.slice(0, 100).map(r => (
                    <tr key={r.line} className="border-b border-gray-50">
                      <td className="px-2 py-1 text-gray-400" dir="ltr">#{r.line}</td>
                      <td className="px-2 py-1">{r.data.name}</td>
                      <td className={cn('px-2 py-1', r.status === 'error' ? 'text-red-600' : 'text-amber-600')}>{r.reasons.map(x => x.msg).join('; ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex gap-2 flex-wrap">
            {res.created === undefined && file && res.counts.ok > 0 && (
              <button onClick={() => send(file, true)} disabled={busy}
                className="px-4 py-2 rounded-xl text-white text-sm font-semibold disabled:opacity-50" style={{ background: RED }}>
                {t('ui.importConfirm')} ({res.counts.ok})
              </button>
            )}
            {bad.length > 0 && <button onClick={report} className="px-4 py-2 rounded-xl text-sm bg-gray-100 hover:bg-gray-200 flex items-center gap-1.5"><Download size={14} /> {t('ui.importReport')}</button>}
          </div>
        </div>
      )}
    </div>
  )
}

// ─── "Needs review" queue: letters that did not fit a group + inviter ───────────

interface ReviewItem { id: number; received_at: string; reason: string; groupName?: string; invitedByRaw?: string; name?: string; meetingDates?: string[] }

function MailReviewSection() {
  const ro = useRO()
  const { t } = useTranslation()
  const [items, setItems] = useState<ReviewItem[] | null>(null)
  const [groups, setGroups] = useState<{ id: number; name: string }[]>([])
  const [pick, setPick] = useState<Record<number, { group?: number; member?: number }>>({})
  const [members, setMembers] = useState<Record<number, { id: number; name: string }[]>>({})
  const [busy, setBusy] = useState<number | null>(null)
  const [err, setErr] = useState('')

  const load = () => api('/api/mail-review').then(r => r.json()).then(d => { setItems(d.items); setGroups(d.groups) })
  useEffect(() => { load() }, [])

  const chooseGroup = async (id: number, gid: number) => {
    setPick(p => ({ ...p, [id]: { group: gid || undefined } }))
    if (gid && !members[gid]) {
      const list = await api(`/api/members?group_id=${gid}`).then(r => r.json())
      setMembers(m => ({ ...m, [gid]: (list as { id: number; name: string }[]).map(x => ({ id: x.id, name: x.name })) }))
    }
  }
  const act = async (id: number, action: 'resolve' | 'dismiss') => {
    setBusy(id); setErr('')
    try {
      const body = action === 'resolve' ? { group_id: pick[id]?.group, member_id: pick[id]?.member } : {}
      const r = await api(`/api/mail-review/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) })
      if (!r.ok) setErr((await r.json()).error || 'Error')
      await load()
    } finally { setBusy(null) }
  }

  if (!items) return <div className="flex justify-center py-16"><Loader2 className="animate-spin text-gray-400" /></div>
  return (
    <div className="space-y-4 max-w-3xl">
      <h1 className="text-2xl font-bold text-gray-900">{t('ui.mailReview')}</h1>
      <p className="text-sm text-gray-500">{t('ui.mrHint')}</p>
      {err && <p className="text-sm text-red-600">{err}</p>}
      {items.length === 0 && <div className="bg-white rounded-2xl p-6 shadow-sm text-gray-500 text-sm">{t('ui.mrEmpty')}</div>}
      {items.map(it => {
        const p = pick[it.id] || {}
        return (
          <div key={it.id} className="bg-white rounded-2xl p-5 shadow-sm space-y-3">
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
              <span className="text-gray-400" dir="ltr">{new Date(it.received_at).toLocaleString()}</span>
              <span><b>{t('ui.mrGuest')}:</b> {it.name || '—'}</span>
              <span><b>{t('ui.mrLetterGroup')}:</b> {it.groupName || '—'}</span>
              <span><b>{t('ui.mrLetterInviter')}:</b> {it.invitedByRaw || '—'}</span>
              {it.meetingDates?.[0] && <span dir="ltr"><b>{t('ui.mrDate')}:</b> {it.meetingDates[0]}</span>}
            </div>
            <p className="text-sm text-amber-700">⚠️ {t(`ui.mrReason_${it.reason}`, { defaultValue: it.reason })}</p>
            <div className="flex flex-wrap gap-2 items-center">
              <select value={p.group ?? ''} onChange={e => chooseGroup(it.id, Number(e.target.value))}
                className="border border-gray-200 rounded-xl px-3 py-1.5 text-sm">
                <option value="">{t('ui.mrPickGroup')}</option>
                {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
              <select value={p.member ?? ''} disabled={!p.group}
                onChange={e => setPick(s => ({ ...s, [it.id]: { ...s[it.id], member: Number(e.target.value) || undefined } }))}
                className="border border-gray-200 rounded-xl px-3 py-1.5 text-sm disabled:opacity-50">
                <option value="">{t('ui.mrPickInviter')}</option>
                {(p.group ? members[p.group] || [] : []).map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              {!ro && <><button onClick={() => act(it.id, 'resolve')} disabled={busy === it.id || !p.group || !p.member}
                className="px-4 py-1.5 rounded-xl text-white text-sm font-semibold disabled:opacity-40" style={{ background: RED }}>{t('ui.mrCreate')}</button>
              <button onClick={() => act(it.id, 'dismiss')} disabled={busy === it.id}
                className="px-4 py-1.5 rounded-xl border border-gray-200 text-gray-600 text-sm disabled:opacity-40">{t('ui.mrDismiss')}</button></>}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ─── WhatsApp connection window ──────────────────────────────────────────────

type WahaInfo = {
  session: string
  status: string
  ok: boolean
  state: 'connected' | 'scan' | 'starting' | 'restart' | 'unavailable'
  me: { pushName: string; number: string } | null
  lastProblem: { at: string; status: string } | null
}

const WAHA_POLL_MS: Record<WahaInfo['state'], number> = { scan: 3000, starting: 2000, restart: 5000, unavailable: 5000, connected: 15000 }

function WahaConnectModal({ session, onClose, onConnected }: {
  session?: string
  onClose: () => void
  onConnected: () => void
}) {
  const { t, i18n } = useTranslation()
  const q = session ? `?session=${encodeURIComponent(session)}` : ''
  const [info, setInfo] = useState<WahaInfo | null>(null)
  const [justConnected, setJustConnected] = useState(false)
  const [tab, setTab] = useState<'qr' | 'code'>('qr')
  const [qr, setQr] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  const [codeSupported, setCodeSupported] = useState(true)
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [codeError, setCodeError] = useState('')
  const [codeBusy, setCodeBusy] = useState(false)
  const openedConnected = useRef<boolean | null>(null)

  const loadStatus = async () => {
    try {
      const d: WahaInfo = await api(`/api/waha/status${q}`).then(r => r.json())
      setInfo(d)
      if (openedConnected.current === null) openedConnected.current = d.state === 'connected'
      if (d.state === 'connected' && openedConnected.current === false) {
        setJustConnected(true)
        onConnected()
        setTimeout(onClose, 2000)
      }
      if (d.state === 'connected') onConnected()
      return d
    } catch {
      setInfo(prev => ({ session: session || 'default', status: 'UNAVAILABLE', ok: false, state: 'unavailable', me: null, lastProblem: prev?.lastProblem ?? null }))
      return null
    }
  }

  // Status polling: 3 s on QR, 2 s while starting, slower otherwise
  const state = info?.state
  useEffect(() => {
    if (justConnected) return
    const id = setTimeout(loadStatus, state ? WAHA_POLL_MS[state] : 0)
    return () => clearTimeout(id)
  }, [info, justConnected])

  const loadQr = async () => {
    setRefreshing(true)
    try {
      const d = await api(`/api/waha/qr${q}`).then(r => r.json())
      setQr(d.found ? d.qr : '')
    } catch { setQr('') } finally { setRefreshing(false) }
  }

  // QR: fetch when the session starts waiting for a scan, then refresh every 15 s
  useEffect(() => {
    if (state !== 'scan' || tab !== 'qr') { if (state !== 'scan') setQr(''); return }
    loadQr()
    const id = setInterval(loadQr, 15000)
    return () => clearInterval(id)
  }, [state, tab])

  const restart = async () => {
    setBusy(true)
    try {
      await api(`/api/waha/restart${q}`, { method: 'POST' })
      setInfo(prev => prev ? { ...prev, status: 'STARTING', state: 'starting' } : prev)
    } finally { setBusy(false) }
  }

  const disconnect = async () => {
    setBusy(true)
    try {
      await api(`/api/waha/logout${q}`, { method: 'POST' })
      setConfirmOff(false)
      openedConnected.current = false
      await loadStatus()
    } finally { setBusy(false) }
  }

  const requestCode = async () => {
    setCodeBusy(true); setCodeError(''); setCode('')
    try {
      const r = await api(`/api/waha/request-code${q}`, { method: 'POST', body: JSON.stringify({ phoneNumber: phone }) })
      const d = await r.json().catch(() => ({}))
      if (r.ok && d.code) setCode(String(d.code))
      else if (r.status === 409) setCodeError(t('ui.waCodeNotInScan'))
      else if (r.status === 400) setCodeError(t('ui.waCodeBadNumber'))
      else { setCodeSupported(false); setTab('qr') } // WAHA/engine does not support it: hide the tab
    } catch { setCodeError(t('ui.waUnavailable')) } finally { setCodeBusy(false) }
  }

  const problemText = info?.lastProblem
    ? t('ui.waLastProblem', { time: new Date(info.lastProblem.at).toLocaleString(i18n.language), status: info.lastProblem.status })
    : ''

  const body = () => {
    if (!info) return <div className="flex justify-center py-12"><Loader2 className="animate-spin text-gray-400" /></div>
    switch (info.state) {
      case 'connected':
        return (
          <div className="flex flex-col items-center py-8 gap-4 text-center">
            <div className="text-5xl">✅</div>
            <p className="font-semibold text-gray-900">
              {t('ui.waConnectedAs', { name: info.me?.pushName || '—' })}{' '}
              <span dir="ltr" className="inline-block text-gray-600">({info.me?.number ? `+${info.me.number}` : '—'})</span>
            </p>
            {!confirmOff ? (
              <button onClick={() => setConfirmOff(true)}
                className="px-4 py-2 rounded-xl border border-red-200 text-red-600 text-sm font-semibold hover:bg-red-50">
                {t('ui.waDisconnect')}
              </button>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <p className="text-sm text-gray-600 max-w-xs">{t('ui.waDisconnectConfirm')}</p>
                <div className="flex gap-2">
                  <button onClick={disconnect} disabled={busy}
                    className="px-4 py-2 rounded-xl bg-red-600 text-white text-sm font-semibold disabled:opacity-50 flex items-center gap-2">
                    {busy && <Loader2 size={13} className="animate-spin" />} {t('ui.waDisconnectYes')}
                  </button>
                  <button onClick={() => setConfirmOff(false)} className="px-4 py-2 rounded-xl bg-gray-100 text-gray-700 text-sm font-semibold">{t('common.cancel')}</button>
                </div>
              </div>
            )}
          </div>
        )
      case 'starting':
        return (
          <div className="flex flex-col items-center py-12 gap-3">
            <Loader2 className="animate-spin text-gray-400" />
            <p className="text-sm text-gray-500">{t('ui.waStarting')}</p>
          </div>
        )
      case 'restart':
        return (
          <div className="flex flex-col items-center py-10 gap-3 text-center">
            <p className="text-sm text-gray-600">{t('ui.waStopped', { status: info.status })}</p>
            <button onClick={restart} disabled={busy}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gray-900 text-white text-sm font-semibold hover:bg-gray-800 disabled:opacity-50">
              {busy ? <Loader2 size={13} className="animate-spin" /> : '🔄'} {t('ui.waRestartBtn')}
            </button>
          </div>
        )
      case 'unavailable':
        return (
          <div className="flex flex-col items-center py-10 gap-2 text-center">
            <p className="text-sm font-semibold text-red-600">{t('ui.waUnavailable')}</p>
            <p className="text-xs text-gray-500">{t('ui.waUnavailableHint')}</p>
          </div>
        )
      case 'scan':
        return (
          <div>
            {codeSupported && (
              <div className="flex gap-1 mb-3 p-1 bg-gray-100 rounded-xl">
                {(['qr', 'code'] as const).map(k => (
                  <button key={k} onClick={() => setTab(k)}
                    className={cn('flex-1 py-1.5 rounded-lg text-sm font-medium', tab === k ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500')}>
                    {k === 'qr' ? t('ui.waTabQr') : t('ui.waTabCode')}
                  </button>
                ))}
              </div>
            )}
            {tab === 'qr' || !codeSupported ? (
              <div className="flex flex-col items-center gap-3">
                <p className="text-sm font-semibold text-gray-900">{t('ui.scanQr')}</p>
                <p className="text-xs text-gray-500 text-center">{t('ui.scanPath')}</p>
                {qr
                  ? <img src={qr} alt="WhatsApp QR" className="w-full max-w-xs rounded-xl bg-white p-2" />
                  : <div className="py-10 flex flex-col items-center gap-2 text-sm text-gray-500"><Loader2 className="animate-spin" />{t('ui.waWaitQr')}</div>}
                <button onClick={loadQr} disabled={refreshing}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-gray-200 text-gray-700 text-sm font-semibold hover:bg-gray-50 disabled:opacity-50">
                  {refreshing ? <Loader2 size={13} className="animate-spin" /> : '🔄'} {t('ui.refreshQr')}
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <label className="text-xs font-medium text-gray-500">{t('ui.waPhoneLabel')}</label>
                <input value={phone} onChange={e => setPhone(e.target.value)} dir="ltr" inputMode="tel" placeholder="972501234567"
                  className={cn('w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400', LTR_INPUT)} />
                <button onClick={requestCode} disabled={codeBusy || phone.replace(/\D/g, '').length < 8}
                  className="py-2.5 rounded-xl bg-gray-900 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
                  {codeBusy && <Loader2 size={14} className="animate-spin" />} {t('ui.waGetCode')}
                </button>
                {codeError && <p className="text-sm text-red-600">{codeError}</p>}
                {code && (
                  <div className="text-center">
                    <p dir="ltr" className="text-4xl font-black tracking-[0.25em] text-gray-900 py-3">{code}</p>
                    <p className="text-xs text-gray-500">{t('ui.waCodeInstr')}</p>
                  </div>
                )}
              </div>
            )}
          </div>
        )
    }
  }

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
      className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <motion.div initial={{ scale: 0.92, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.92, opacity: 0 }}
        className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}>
        {justConnected ? (
          <div className="flex flex-col items-center justify-center py-12 px-6">
            <div className="text-5xl mb-4">✅</div>
            <p className="text-xl font-bold text-green-600">{t('ui.waConnectedExcl')}</p>
          </div>
        ) : (
          <>
            <div className="flex items-start justify-between p-5 border-b border-gray-100">
              <h3 className="font-bold text-gray-900 text-base">{t('ui.waWindowTitle')}</h3>
              <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-100 text-gray-400 ml-4 flex-shrink-0"><X size={16} /></button>
            </div>
            <div className="flex-1 overflow-auto p-4 min-h-0">{body()}</div>
            {problemText && <div className="px-4 py-3 border-t border-gray-100 text-xs text-gray-500">{problemText}</div>}
          </>
        )}
      </motion.div>
    </motion.div>
  )
}

// ─── Main App ────────────────────────────────────────────────────────────────

type OwnerOpen = { group: { id: number; name: string }; section: Section; back: () => void }

// The group screens. /admin: the group of the token. /owner: the group opened from the panel (owner != null).
function AdminApp({ owner }: { owner?: OwnerOpen }) {
  const { t, i18n } = useTranslation()
  const isRtl = i18n.language === 'he'
  const [authed, setAuthed] = useState(() => !!localStorage.getItem(TOKEN_KEY))
  // The group of this screen: for /admin the group of the token, for /owner the one opened in the panel.
  const [current, setCurrent] = useState<GroupRow | null>(null)
  const reloadGroups = useCallback(async () => {
    const r = await api('/api/group')
    if (!r.ok) return
    const g = await r.json()
    setCurrent({ id: g.id, slug: g.slug, name: g.name, status: g.status, default_language: g.default_language })
  }, [])
  useEffect(() => { if (authed) reloadGroups() }, [authed, reloadGroups])
  const [me, setMe] = useState<Me | null>(null)
  const [profileSignal, setProfileSignal] = useState(0)
  useEffect(() => {
    if (!authed) return
    api('/api/auth/me').then(r => r.json()).then(setMe).catch(() => {})
  }, [authed])
  const groupId = current ? current.id : null
  const groupCtx = useMemo(() => ({
    current, reload: reloadGroups, owner: !!owner, back: owner ? owner.back : () => {},
  }), [current, reloadGroups, owner])

  // a link from a WhatsApp message to a candidate's checklist: /admin?group=<slug>#admission-<id>
  const hashAdmission = /^#admission-(\d+)$/.exec(window.location.hash)
  const [admissionFocus] = useState<number | null>(hashAdmission ? Number(hashAdmission[1]) : null)
  const [section, setSection] = useState<Section>(owner ? owner.section : hashAdmission ? 'admission' : 'dashboard')
  const [collapsed, setCollapsed] = useState(false)
  const [inviteForDashboard, setInviteForDashboard] = useState(false)
  const [nextMeeting, setNextMeeting] = useState('')
  const [allMembers, setAllMembers] = useState<Member[]>([])
  const [wahaOk, setWahaOk] = useState<boolean | null>(null)
  const [wahaBannerDismissed, setWahaBannerDismissed] = useState(false)
  const isMobile = useIsMobile()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [wahaQrOpen, setWahaQrOpen] = useState(false)

  useEffect(() => {
    if (!authed || groupId === null) return
    Promise.all([
      api('/api/settings/next-meeting').then(r => r.json()),
      api('/api/members?active=true').then(r => r.json()),
    ]).then(([s, m]) => {
      setNextMeeting(s.date || '')
      setAllMembers(m)
    })
  }, [authed, groupId])

  // WAHA status polling — every 60 s
  useEffect(() => {
    if (!authed || groupId === null) return
    const check = () =>
      api('/api/waha/status')
        .then(r => r.json())
        .then(d => setWahaOk(!!d.ok))
        .catch(() => setWahaOk(false))
    setWahaOk(null)
    check()
    const id = setInterval(check, 60_000)
    return () => clearInterval(id)
  }, [authed, groupId])

  // Reset banner dismiss when WhatsApp reconnects
  useEffect(() => { if (wahaOk === true) setWahaBannerDismissed(false) }, [wahaOk])

  const logout = () => { if (owner) { owner.back(); return } localStorage.removeItem(TOKEN_KEY); setAuthed(false) }

  if (!authed) {
    if (!OWNER_PAGE) { window.location.replace('/login'); return null }       // old /admin links: sign in on /login (task 18)
    return <LoginScreen onLogin={() => setAuthed(true)} />
  }
  if (current === null || me === null) return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin text-gray-400" /></div>

  const sidebarW = isMobile ? 0 : collapsed ? 64 : 240
  const showBanner = wahaOk === false && !wahaBannerDismissed

  const SECTIONS: Record<Section, React.ReactNode> = {
    dashboard:     <Dashboard onInvite={() => setInviteForDashboard(true)} onNavigate={setSection} nextMeeting={nextMeeting} onNextMeetingChange={setNextMeeting} />,
    guests:        <GuestsSection />,
    members:       <MembersSection />,
    voting:        <VotingSection />,
    'group-value': <GroupValueSection />,
    presentations: <PresentationsSection />,
    'mail-review': <MailReviewSection />,
    admission:     <AdmissionSection api={api} readOnly={me?.role === 'member'} isAdmin={me?.role !== 'member'} focusId={admissionFocus} />,
    messages:      <MessagesSection />,
    'group-settings': <GroupSettingsSection />,
  }

  return (
    <GroupCtx.Provider value={groupCtx}>
    <MeCtx.Provider value={{ me, profileSignal, openProfile: () => { setSection('members'); setProfileSignal(n => n + 1) } }}>
    <div className="min-h-screen bg-gray-100">
      {isMobile ? (
        <>
          <div className="sticky top-0 z-30 flex items-center gap-3 h-12 px-3 bg-gray-900 text-white">
            <button onClick={() => setDrawerOpen(true)} className="p-2 -ml-2 rounded-lg hover:bg-white/10" aria-label={t('ui.menu')}>
              <Menu size={20} />
            </button>
            <span className="font-black tracking-wider" style={{ color: RED }}>BNI</span>
            <span className="text-[10px] font-semibold text-white/40 tracking-widest uppercase"><GroupNameLabel /></span>
          </div>
          {drawerOpen && (
            <>
              <div className="fixed inset-0 bg-black/50 z-40" onClick={() => setDrawerOpen(false)} />
              <Sidebar section={section} collapsed={false}
                onNav={s => { setSection(s); setDrawerOpen(false) }}
                onCollapse={() => setDrawerOpen(false)} onLogout={logout} wahaOk={wahaOk} onWaha={() => setWahaQrOpen(true)} />
            </>
          )}
        </>
      ) : (
        <Sidebar section={section} collapsed={collapsed} onNav={setSection}
          onCollapse={() => setCollapsed(c => !c)} onLogout={logout} wahaOk={wahaOk} onWaha={() => setWahaQrOpen(true)} />
      )}
      <main className="transition-all duration-300 min-h-screen"
        style={isRtl ? { paddingRight: sidebarW } : { paddingLeft: sidebarW }}>
        <GroupBar />
        {/* WhatsApp disconnection banner */}
        <AnimatePresence>
          {showBanner && (
            <motion.div initial={{ opacity: 0, y: -40 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -40 }}
              transition={{ duration: 0.2 }}
              className="flex items-center gap-3 bg-red-600 text-white px-5 py-3">
              <span className="text-sm font-medium flex-1">
                ⚠️ {t('ui.waDownBanner')}
              </span>
              {me?.role !== 'member' && <button onClick={() => setWahaQrOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/20 hover:bg-white/30 text-sm font-semibold flex-shrink-0 transition-colors">
                🔄 {t('ui.reconnect')}
              </button>}
              <button onClick={() => setWahaBannerDismissed(true)}
                className="p-1 rounded hover:bg-red-700 flex-shrink-0">
                <X size={16} />
              </button>
            </motion.div>
          )}
        </AnimatePresence>
        <div className="p-3 sm:p-6 max-w-7xl mx-auto">
          <AnimatePresence mode="wait">
            <motion.div key={section} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.15 }}>
              {SECTIONS[section]}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
      {/* Global invite modal triggered from dashboard */}
      <AnimatePresence>
        {inviteForDashboard && allMembers.length > 0 && (
          <InviteModal members={allMembers} nextMeeting={nextMeeting} onClose={() => setInviteForDashboard(false)} />
        )}
      </AnimatePresence>
      {/* WAHA QR reconnect modal */}
      <AnimatePresence>
        {wahaQrOpen && (
          <WahaConnectModal
            onClose={() => setWahaQrOpen(false)}
            onConnected={() => setWahaOk(true)}
          />
        )}
      </AnimatePresence>
    </div>
    </MeCtx.Provider>
    </GroupCtx.Provider>
  )
}

// ─── Owner panel (/owner, task 17g) ──────────────────────────────────────────────────────────────

interface OwnerGroupRow extends GroupRow { whatsapp: string; members: number; guests: number }

function OwnerHome({ onOpen, onLogout }: { onOpen: (g: OwnerGroupRow, section: Section) => void; onLogout: () => void }) {
  const { t } = useTranslation()
  const [list, setList] = useState<OwnerGroupRow[] | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [fromChapter, setFromChapter] = useState<ChapterRow | null>(null)
  const [dirOpen, setDirOpen] = useState(false)
  const [note, setNote] = useState('')
  const load = useCallback(async () => {
    const r = await api('/api/owner/groups')
    if (r.ok) setList(await r.json())
  }, [])
  useEffect(() => { load() }, [load])
  const th = 'px-3 py-2 text-start text-xs font-semibold text-gray-500'
  const btn = 'px-3 py-1.5 rounded-lg text-xs font-medium'
  return (
    <div className="min-h-screen bg-gray-100">
      <div className="bg-indigo-700 text-white px-4 py-3 flex items-center gap-3">
        <span className="font-black tracking-wider">BNI</span>
        <span className="font-semibold">{t('ui.ownerPanel')}</span>
        <div className="ml-auto flex items-center gap-2">
          <LangSwitcher />
          <button onClick={onLogout} className="px-3 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-xs flex items-center gap-1.5"><LogOut size={14} /> {t('nav.logout')}</button>
        </div>
      </div>
      <div className="p-3 sm:p-6 max-w-6xl mx-auto space-y-5">
        {note && (
          <div className="bg-amber-100 text-amber-900 text-sm px-4 py-2 rounded-xl flex items-center gap-2">
            <span className="flex-1">{note}</span><button onClick={() => setNote('')}><X size={14} /></button>
          </div>
        )}
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold text-gray-900">{t('ui.ownerGroups')}</h1>
          <button onClick={() => setCreateOpen(true)} className="ml-auto flex items-center gap-1.5 px-4 py-2 rounded-xl text-white text-sm font-semibold" style={{ background: RED }}>
            <Plus size={16} /> {t('ui.createGroup')}
          </button>
        </div>
        <div className="bg-white rounded-2xl shadow-sm overflow-x-auto">
          {list === null ? <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b border-gray-100">
                <th className={th}>{t('ui.groupName')}</th><th className={th}>Slug</th><th className={th}>{t('ui.colStatus')}</th>
                <th className={th}>WhatsApp</th><th className={th}>{t('ui.colMembers')}</th><th className={th}>{t('ui.colGuests')}</th><th />
              </tr></thead>
              <tbody>
                {list.map(g => (
                  <tr key={g.id} className="border-b border-gray-50">
                    <td className="px-3 py-2 font-medium text-gray-900">{g.name}</td>
                    <td className="px-3 py-2 text-gray-500" dir="ltr">{g.slug}</td>
                    <td className="px-3 py-2">
                      <span className={cn('px-2 py-0.5 rounded-full text-xs font-semibold', g.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-800')}>
                        {g.status === 'active' ? t('ui.statusActiveShort') : t('ui.statusSetup')}</span>
                    </td>
                    <td className="px-3 py-2"><span className={cn('text-xs font-medium', g.whatsapp === 'WORKING' ? 'text-green-600' : 'text-red-500')} dir="ltr">{g.whatsapp}</span></td>
                    <td className="px-3 py-2">{g.members}</td>
                    <td className="px-3 py-2">{g.guests}</td>
                    <td className="px-3 py-2">
                      <div className="flex gap-2 justify-end flex-wrap">
                        <button onClick={() => onOpen(g, 'group-settings')} className={cn(btn, 'bg-gray-100 hover:bg-gray-200')}>{t('ui.openCard')}</button>
                        <button onClick={() => onOpen(g, 'dashboard')} className={cn(btn, 'text-white')} style={{ background: RED }}>{t('ui.openAsAdmin')}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div>
          <button onClick={() => setDirOpen(o => !o)} className="text-lg font-bold text-gray-900 mb-2 flex items-center gap-2">
            {t('ui.dirTitle')} <span className="text-sm text-gray-400 font-normal">{dirOpen ? '▲' : '▼'}</span>
          </button>
          {dirOpen && <ChaptersDirectory groupsList={list || []} onCreate={setFromChapter} onLinked={load} />}
        </div>
        <div>
          <h2 className="text-lg font-bold text-gray-900 mb-2">{t('ui.ownerLetters')}</h2>
          <MailReviewSection />
        </div>
      </div>
      {(createOpen || fromChapter) && (
        <CreateGroupModal chapter={fromChapter || undefined} onClose={() => { setCreateOpen(false); setFromChapter(null) }} onCreated={async (id, wahaError) => {
          setCreateOpen(false); setFromChapter(null)
          await load()
          setNote(wahaError ? t('ui.cgWahaFail', { err: wahaError }) : '')
          const r = await api('/api/owner/groups'); if (r.ok) { const l: OwnerGroupRow[] = await r.json(); setList(l); const g = l.find(x => x.id === id); if (g) onOpen(g, 'group-settings') }
        }} />
      )}
    </div>
  )
}

// ─── Messages (task 19): the texts of the WhatsApp messages and the schedule of the automatic mailings, per group ───────

interface MsgRow { key: string; to: string; variantOf: string | null; locked: boolean; enabled: boolean; updated_at: string | null; updated_by: string | null }
interface MsgDetail { key: string; to: string; vars: string[]; required: string[]; locked: boolean; body: string; enabled: boolean; default_body: string; preview: string }
interface SchedJob { job_key: string; msg: string; guest: boolean; enabled: boolean; kind: 'before' | 'after' | 'daily'; days_before: number | null; time: string | null; after_minutes: number | null
  next: { text: string } | null; last_run: { meeting_date: string; started_at: string; result: string } | null }

function msgTitle(t: (k: string, o?: Record<string, unknown>) => string, key: string) {
  const m = /^(voting|contacts)_v(\d+)$/.exec(key)
  return m ? t(`msg.title.${m[1]}_variant`, { n: m[2] }) : t(`msg.title.${key}`)
}
const msgWhenKey = (key: string) => (/^voting_v/.test(key) ? 'voting_variant' : /^contacts_v/.test(key) ? 'contacts_variant' : key)

function MessageEditor({ row, onClose, onSaved }: { row: MsgRow; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation()
  const ro = useRO()
  const [d, setD] = useState<MsgDetail | null>(null)
  const [body, setBody] = useState('')
  const [enabled, setEnabled] = useState(true)
  const [preview, setPreview] = useState('')
  const [err, setErr] = useState(''); const [ok, setOk] = useState('')
  const [busy, setBusy] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    api(`/api/messages/${row.key}`).then(r => r.json()).then((x: MsgDetail) => { setD(x); setBody(x.body); setEnabled(x.enabled); setPreview(x.preview) })
  }, [row.key])
  useEffect(() => {                                   // live preview on the data of the nearest meeting
    if (!d || ro) return
    const id = setTimeout(async () => {
      const r = await api(`/api/messages/${row.key}/preview`, { method: 'POST', body: JSON.stringify({ body }) })
      const x = await r.json().catch(() => ({}))
      if (r.ok) { setPreview(x.text); setErr('') } else setErr(x.error || '')
    }, 350)
    return () => clearTimeout(id)
  }, [body, d, ro, row.key])
  const insert = (v: string) => {
    const el = ta.current; const tok = `{${v}}`
    if (!el) { setBody(b => b + tok); return }
    const a = el.selectionStart, z = el.selectionEnd
    setBody(body.slice(0, a) + tok + body.slice(z))
    setTimeout(() => { el.focus(); el.selectionStart = el.selectionEnd = a + tok.length }, 0)
  }
  const save = async () => {
    setBusy(true); setErr(''); setOk('')
    const r = await api(`/api/messages/${row.key}`, { method: 'PUT', body: JSON.stringify({ body, enabled }) })
    const x = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(x.error || `HTTP ${r.status}`); return }
    setOk(t('msg.saved')); onSaved()
  }
  const reset = async () => {
    if (!window.confirm(t('msg.resetConfirm'))) return
    const r = await api(`/api/messages/${row.key}/reset`, { method: 'POST', body: '{}' })
    const x = await r.json().catch(() => ({}))
    if (r.ok) { setBody(x.body); setOk(t('msg.saved')); onSaved() }
  }
  const test = async () => {
    setBusy(true); setErr(''); setOk('')
    const r = await api(`/api/messages/${row.key}/test`, { method: 'POST', body: JSON.stringify({ body }) })
    const x = await r.json().catch(() => ({}))
    setBusy(false)
    if (r.ok) setOk(t('msg.testSent'))
    else setErr(x.error === 'whatsapp_not_working' ? t('members.pwNoWhatsapp', { status: x.status || '' }) : (x.error || `HTTP ${r.status}`))
  }
  const btn = 'px-4 py-2 rounded-xl text-sm font-medium disabled:opacity-50'
  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-3" onClick={onClose}>
      <div className="bg-white rounded-2xl p-5 w-full max-w-3xl max-h-[92vh] overflow-y-auto space-y-3" onClick={e => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold text-gray-900">{msgTitle(t, row.key)}</h2>
            <p className="text-xs text-gray-500">{t(`msg.to.${row.to}`)} · {t(`msg.when.${msgWhenKey(row.key)}`)}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
        </div>
        {!d ? <Loader2 className="animate-spin text-gray-400" /> : (
          <>
            <label className={cn('flex items-center gap-2 text-sm', d.locked && 'opacity-60')}>
              <input type="checkbox" checked={enabled} disabled={ro || d.locked} onChange={e => setEnabled(e.target.checked)} />
              {t('msg.enabled')}{d.locked && <span className="text-xs text-gray-400"> — {t('msg.locked')}</span>}
            </label>
            <textarea ref={ta} value={body} onChange={e => setBody(e.target.value)} readOnly={ro} rows={14} dir="auto" spellCheck={false}
              className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm font-mono focus:outline-none focus:border-red-400" />
            {!ro && <div>
              <p className="text-xs font-medium text-gray-500 mb-1">{t('msg.placeholders')}</p>
              <div className="flex flex-wrap gap-1.5" dir="ltr">
                {d.vars.map(v => (
                  <button key={v} onClick={() => insert(v)} title={d.required.includes(v) ? t('msg.required') : ''}
                    className={cn('px-2 py-0.5 rounded-lg text-xs font-mono', d.required.includes(v) ? 'bg-red-50 text-red-700 hover:bg-red-100' : 'bg-gray-100 hover:bg-gray-200 text-gray-700')}>{`{${v}}`}</button>
                ))}
              </div>
              <p className="text-xs text-gray-400 mt-2">{t('msg.syntaxHint')}</p>
            </div>}
            <div>
              <p className="text-xs font-medium text-gray-500 mb-1">{t('msg.preview')}</p>
              <pre dir="auto" className="whitespace-pre-wrap text-sm bg-emerald-50 border border-emerald-100 rounded-xl p-3 font-sans">{preview}</pre>
            </div>
            {err && <p className="text-sm text-red-600">{err}</p>}
            {ok && <p className="text-sm text-green-700">{ok}</p>}
            {!ro && <div className="flex gap-2 flex-wrap justify-end pt-1">
              <button onClick={reset} disabled={busy} className={cn(btn, 'bg-gray-100 hover:bg-gray-200 text-gray-700 me-auto')}>{t('msg.reset')}</button>
              <button onClick={test} disabled={busy} className={cn(btn, 'bg-gray-100 hover:bg-gray-200 text-gray-700')}>{t('msg.sendTest')}</button>
              <button onClick={save} disabled={busy} className={cn(btn, 'text-white')} style={{ background: RED }}>{t('ui.save')}</button>
            </div>}
          </>
        )}
      </div>
    </div>
  )
}

function ScheduleRow({ job, groupGuest, onSaved }: { job: SchedJob; groupGuest: boolean; onSaved: () => void }) {
  const { t } = useTranslation()
  const ro = useRO()
  const [f, setF] = useState({ enabled: job.enabled, kind: job.kind, days_before: job.days_before ?? 0, time: job.time ?? '10:00', after_minutes: job.after_minutes ?? 0 })
  const [err, setErr] = useState('')
  useEffect(() => { setF({ enabled: job.enabled, kind: job.kind, days_before: job.days_before ?? 0, time: job.time ?? '10:00', after_minutes: job.after_minutes ?? 0 }) }, [job])
  const save = async (patch: Partial<typeof f>) => {
    const next = { ...f, ...patch }; setF(next); setErr('')
    const r = await api(`/api/schedule/${job.job_key}`, { method: 'PUT', body: JSON.stringify(next) })
    const x = await r.json().catch(() => ({}))
    if (!r.ok) { setErr(x.error || `HTTP ${r.status}`); return }
    onSaved()
  }
  const input = 'border border-gray-200 rounded-lg px-2 py-1 text-sm focus:outline-none focus:border-red-400'
  void groupGuest
  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm space-y-2">
      <div className="flex items-center gap-3 flex-wrap">
        <label className="flex items-center gap-2 font-medium text-sm text-gray-900">
          <input type="checkbox" checked={f.enabled} disabled={ro} onChange={e => save({ enabled: e.target.checked })} />
          {t(`msg.job.${job.job_key}`)}
        </label>
        <span className="text-xs text-gray-400">{t(`msg.title.${job.msg}`)}</span>
      </div>
      <fieldset disabled={ro} className="flex items-center gap-2 flex-wrap text-sm text-gray-700 border-0 p-0 m-0 min-w-0">
        {job.kind !== 'daily' && (
          <select value={f.kind} onChange={e => save({ kind: e.target.value as 'before' | 'after' })} className={input}>
            <option value="before">{t('msg.kindBefore')}</option><option value="after">{t('msg.kindAfter')}</option>
          </select>
        )}
        {f.kind === 'before' && <><input type="number" min={0} max={6} value={f.days_before} onChange={e => setF({ ...f, days_before: Number(e.target.value) })} onBlur={() => save({})} className={cn(input, 'w-16')} dir="ltr" /><span>{t('msg.daysBefore')}</span></>}
        {f.kind === 'after' && <><input type="number" min={0} max={720} value={f.after_minutes} onChange={e => setF({ ...f, after_minutes: Number(e.target.value) })} onBlur={() => save({})} className={cn(input, 'w-20')} dir="ltr" /><span>{t('msg.minutesAfter')}</span></>}
        {f.kind === 'daily' && <span>{t('msg.everyDay')}</span>}
        {f.kind !== 'after' && <><span>{t('msg.atTime')}</span><input type="time" value={f.time} onChange={e => setF({ ...f, time: e.target.value })} onBlur={() => save({})} className={input} dir="ltr" /></>}
      </fieldset>
      <p className="text-xs text-gray-500">{job.next ? <>{t('msg.nextSend')}: <span className="font-semibold text-gray-800">{job.next.text}</span></> : (f.enabled ? t('msg.noMeetingDay') : t('msg.off'))}
        {job.guest && <span className="text-gray-400"> · {t('msg.guestWindow')}</span>}</p>
      {job.last_run && <p className="text-xs text-gray-400">{t('msg.lastRun')}: {job.last_run.meeting_date} — {job.last_run.result}</p>}
      {err && <p className="text-sm text-red-600">{err}</p>}
    </div>
  )
}

interface CustomMsg { id: number; title: string; body: string; enabled: boolean; kind: 'before' | 'after'; days_before: number | null; time: string | null; after_minutes: number | null
  next: { text: string } | null; last_run: { meeting_date: string; result: string } | null }
type CustomDraft = Omit<CustomMsg, 'id' | 'next' | 'last_run'> & { id: number | null }

function CustomMessageEditor({ draft, vars, onClose, onSaved }: { draft: CustomDraft; vars: string[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useTranslation()
  const ro = useRO()
  const [f, setF] = useState(draft)
  const [preview, setPreview] = useState('')
  const [err, setErr] = useState(''); const [ok, setOk] = useState('')
  const [busy, setBusy] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (ro || !f.body.trim()) { setPreview(''); return }
    const id = setTimeout(async () => {
      const r = await api('/api/custom-messages/preview', { method: 'POST', body: JSON.stringify({ body: f.body }) })
      const x = await r.json().catch(() => ({}))
      if (r.ok) { setPreview(x.text); setErr('') } else setErr(x.error || '')
    }, 350)
    return () => clearTimeout(id)
  }, [f.body, ro])
  const insert = (v: string) => {
    const el = ta.current; const tok = `{${v}}`
    const a = el ? el.selectionStart : f.body.length, z = el ? el.selectionEnd : f.body.length
    setF({ ...f, body: f.body.slice(0, a) + tok + f.body.slice(z) })
    setTimeout(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = a + tok.length } }, 0)
  }
  const send = async (path: string, method: string, body?: unknown) => {
    setBusy(true); setErr(''); setOk('')
    const r = await api(path, { method, body: body === undefined ? undefined : JSON.stringify(body) })
    const x = await r.json().catch(() => ({}))
    setBusy(false)
    if (r.ok) return true
    setErr(x.error === 'whatsapp_not_working' ? t('members.pwNoWhatsapp', { status: x.status || '' }) : (x.error || `HTTP ${r.status}`))
    return false
  }
  const save = async () => {
    if (await send(f.id ? `/api/custom-messages/${f.id}` : '/api/custom-messages', f.id ? 'PUT' : 'POST', f)) { onSaved(); onClose() }
  }
  const remove = async () => {
    if (!f.id || !window.confirm(t('msg.customDeleteConfirm'))) return
    if (await send(`/api/custom-messages/${f.id}`, 'DELETE')) { onSaved(); onClose() }
  }
  const test = async () => { if (await send('/api/custom-messages/test', 'POST', { body: f.body })) setOk(t('msg.testSent')) }
  const btn = 'px-4 py-2 rounded-xl text-sm font-medium disabled:opacity-50'
  const input = 'border border-gray-200 rounded-lg px-2 py-1 text-sm focus:outline-none focus:border-red-400'
  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-3" onClick={onClose}>
      <div className="bg-white rounded-2xl p-5 w-full max-w-3xl max-h-[92vh] overflow-y-auto space-y-3" onClick={e => e.stopPropagation()}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-bold text-gray-900">{f.id ? f.title || draft.title : t('msg.customAdd')}</h2>
            <p className="text-xs text-gray-500">{t('msg.customHint')}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={18} /></button>
        </div>
        <input value={f.title} readOnly={ro} maxLength={80} onChange={e => setF({ ...f, title: e.target.value })} placeholder={t('msg.colName')} dir="auto"
          className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400" />
        <textarea ref={ta} value={f.body} readOnly={ro} rows={10} maxLength={4000} dir="auto" onChange={e => setF({ ...f, body: e.target.value })} placeholder={t('msg.customText')}
          className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm font-mono focus:outline-none focus:border-red-400" />
        {!ro && <div>
          <p className="text-xs font-medium text-gray-500 mb-1">{t('msg.placeholders')}</p>
          <div className="flex flex-wrap gap-1.5" dir="ltr">
            {vars.map(v => <button key={v} onClick={() => insert(v)} className="px-2 py-0.5 rounded-lg text-xs font-mono bg-gray-100 hover:bg-gray-200 text-gray-700">{`{${v}}`}</button>)}
          </div>
        </div>}
        <fieldset disabled={ro} className="flex items-center gap-2 flex-wrap text-sm text-gray-700 border-0 p-0 m-0 min-w-0">
          <select value={f.kind} onChange={e => setF({ ...f, kind: e.target.value as 'before' | 'after', days_before: f.days_before ?? 1, time: f.time ?? '10:00', after_minutes: f.after_minutes ?? 120 })} className={input}>
            <option value="before">{t('msg.kindBefore')}</option><option value="after">{t('msg.kindAfter')}</option>
          </select>
          {f.kind === 'before' && <>
            <input type="number" min={0} max={6} value={f.days_before ?? 0} onChange={e => setF({ ...f, days_before: Number(e.target.value) })} className={cn(input, 'w-16')} />
            <span>{t('msg.daysBefore')}</span><span>{t('msg.atTime')}</span>
            <input type="time" value={f.time ?? '10:00'} onChange={e => setF({ ...f, time: e.target.value })} className={input} dir="ltr" />
          </>}
          {f.kind === 'after' && <>
            <input type="number" min={0} max={720} value={f.after_minutes ?? 0} onChange={e => setF({ ...f, after_minutes: Number(e.target.value) })} className={cn(input, 'w-20')} />
            <span>{t('msg.minutesAfter')}</span>
          </>}
          <span className="text-xs text-gray-400">· {t('msg.guestWindow')}</span>
        </fieldset>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.enabled} disabled={ro} onChange={e => setF({ ...f, enabled: e.target.checked })} />{t('msg.enabled')}
        </label>
        {preview && <div>
          <p className="text-xs font-medium text-gray-500 mb-1">{t('msg.preview')}</p>
          <pre dir="auto" className="whitespace-pre-wrap text-sm bg-emerald-50 border border-emerald-100 rounded-xl p-3 font-sans">{preview}</pre>
        </div>}
        {err && <p className="text-sm text-red-600">{err}</p>}
        {ok && <p className="text-sm text-green-700">{ok}</p>}
        {!ro && <div className="flex gap-2 flex-wrap justify-end pt-1">
          {f.id && <button onClick={remove} disabled={busy} className={cn(btn, 'bg-gray-100 hover:bg-gray-200 text-red-700 me-auto')}>{t('msg.customDelete')}</button>}
          <button onClick={test} disabled={busy || !f.body.trim()} className={cn(btn, 'bg-gray-100 hover:bg-gray-200 text-gray-700')}>{t('msg.sendTest')}</button>
          <button onClick={save} disabled={busy} className={cn(btn, 'text-white')} style={{ background: RED }}>{t('ui.save')}</button>
        </div>}
      </div>
    </div>
  )
}

function CustomMessages() {
  const { t } = useTranslation()
  const ro = useRO()
  const [data, setData] = useState<{ vars: string[]; messages: CustomMsg[] } | null>(null)
  const [edit, setEdit] = useState<CustomDraft | null>(null)
  const load = useCallback(async () => { const r = await api('/api/custom-messages'); if (r.ok) setData(await r.json()) }, [])
  useEffect(() => { load() }, [load])
  const add = () => setEdit({ id: null, title: '', body: '', enabled: false, kind: 'before', days_before: 1, time: '10:00', after_minutes: null })
  return (
    <div>
      <div className="flex items-center gap-3 flex-wrap mb-2">
        <h2 className="text-lg font-bold text-gray-900 me-auto">{t('msg.custom')}</h2>
        {!ro && <button onClick={add} className="px-4 py-2 rounded-xl text-sm font-medium text-white" style={{ background: RED }}>+ {t('msg.customAdd')}</button>}
      </div>
      <div className="space-y-3">
        {data === null ? <Loader2 className="animate-spin text-gray-400" /> : data.messages.length === 0
          ? <p className="text-sm text-gray-500 bg-white rounded-2xl p-4 shadow-sm">{t('msg.customEmpty')}</p>
          : data.messages.map(m => (
            <button key={m.id} onClick={() => setEdit({ ...m })} className="block w-full text-start bg-white rounded-2xl p-4 shadow-sm hover:bg-gray-50">
              <span className="flex items-center gap-3 flex-wrap">
                <span className="font-medium text-sm text-gray-900" dir="auto">{m.title}</span>
                <span className={cn('text-xs', m.enabled ? 'text-green-700' : 'text-gray-400')}>{m.enabled ? t('msg.enabled') : t('msg.off')}</span>
              </span>
              <span className="block text-xs text-gray-500 mt-1">{m.next ? <>{t('msg.nextSend')}: <span className="font-semibold text-gray-800">{m.next.text}</span></> : (m.enabled ? t('msg.noMeetingDay') : '')}</span>
              {m.last_run && <span className="block text-xs text-gray-400">{t('msg.lastRun')}: {m.last_run.meeting_date} — {m.last_run.result}</span>}
            </button>
          ))}
      </div>
      {edit && data && <CustomMessageEditor draft={edit} vars={data.vars} onClose={() => setEdit(null)} onSaved={load} />}
    </div>
  )
}

function MessagesSection() {
  const { t } = useTranslation()
  const [rows, setRows] = useState<MsgRow[] | null>(null)
  const [jobs, setJobs] = useState<SchedJob[] | null>(null)
  const [edit, setEdit] = useState<MsgRow | null>(null)
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api('/api/messages'), api('/api/schedule')])
    if (a.ok) setRows((await a.json()).templates)
    if (b.ok) setJobs((await b.json()).jobs)
  }, [])
  useEffect(() => { load() }, [load])
  const th = 'px-3 py-2 text-start text-xs font-semibold text-gray-500'
  return (
    <div className="space-y-6 max-w-5xl">
      <h1 className="text-2xl font-bold text-gray-900">{t('msg.tab')}</h1>
      <div>
        <h2 className="text-lg font-bold text-gray-900 mb-2">{t('msg.schedule')}</h2>
        <div className="space-y-3">
          {jobs === null ? <Loader2 className="animate-spin text-gray-400" /> : jobs.map(j => <ScheduleRow key={j.job_key} job={j} groupGuest={j.guest} onSaved={load} />)}
        </div>
      </div>
      <div>
        <h2 className="text-lg font-bold text-gray-900 mb-2">{t('msg.templates')}</h2>
        <div className="bg-white rounded-2xl shadow-sm overflow-x-auto">
          {rows === null ? <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div> : (
            <table className="w-full text-sm">
              <thead><tr className="border-b border-gray-100">
                <th className={th}>{t('msg.colName')}</th><th className={th}>{t('msg.colTo')}</th><th className={th}>{t('msg.colWhen')}</th><th className={th}>{t('msg.colOn')}</th><th className={th}>{t('msg.colChanged')}</th>
              </tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.key} onClick={() => setEdit(r)} className="border-b border-gray-50 hover:bg-gray-50 cursor-pointer">
                    <td className="px-3 py-2 font-medium text-gray-900">{msgTitle(t, r.key)}</td>
                    <td className="px-3 py-2 text-gray-600">{t(`msg.to.${r.to}`)}</td>
                    <td className="px-3 py-2 text-gray-600">{t(`msg.when.${msgWhenKey(r.key)}`)}</td>
                    <td className="px-3 py-2">{r.locked ? <span className="text-gray-400 text-xs">{t('msg.always')}</span> : <span className={r.enabled ? 'text-green-700' : 'text-gray-400'}>{r.enabled ? t('msg.on') : t('msg.off')}</span>}</td>
                    <td className="px-3 py-2 text-gray-500 text-xs">{r.updated_at ? new Date(r.updated_at).toLocaleDateString() : '—'}{r.updated_by ? ` · ${r.updated_by}` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
      <CustomMessages />
      {edit && <MessageEditor row={edit} onClose={() => setEdit(null)} onSaved={load} />}
    </div>
  )
}

// ─── Directory of BNI Israel chapters (task 17h): owner only ───────────────────────────────────────────────────

interface ChapterRow {
  id: number; name_he: string; region: string; meeting_weekday: number | null; meeting_time: string | null; meeting_type: string | null
  chair_name: string; chair_phone: string; vice_name: string; vice_phone: string; treasurer_name: string; treasurer_phone: string
  region_director_name: string; region_director_phone: string; page_url: string; bni_name: string
  group_id: number | null; group_name: string | null; group_status: string | null; prefill: ChapterPrefill
}
const person = (name: string, phone: string) => (name || phone ? <>{name}{phone && <> <span dir="ltr" className="whitespace-nowrap">+{phone}</span></>}</> : <>—</>)

function ChaptersDirectory({ groupsList, onCreate, onLinked }: { groupsList: OwnerGroupRow[]; onCreate: (c: ChapterRow) => void; onLinked: () => void; reloadKey?: number }) {
  const { t, i18n } = useTranslation()
  const [rows, setRows] = useState<ChapterRow[] | null>(null)
  const [q, setQ] = useState(''); const [region, setRegion] = useState(''); const [director, setDirector] = useState('')
  const [linking, setLinking] = useState<ChapterRow | null>(null); const [linkTo, setLinkTo] = useState(''); const [err, setErr] = useState('')
  const load = useCallback(async () => { const r = await api('/api/owner/chapters'); if (r.ok) setRows(await r.json()) }, [])
  useEffect(() => { load() }, [load, groupsList.length])
  const dayNames = useMemo(() => Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(i18n.language, { weekday: 'short' }).format(new Date(2023, 0, 1 + i))), [i18n.language])
  const regions = useMemo(() => [...new Set((rows || []).map(r => r.region).filter(Boolean))].sort(), [rows])
  const directors = useMemo(() => [...new Set((rows || []).map(r => r.region_director_name).filter(Boolean))].sort(), [rows])
  const shown = (rows || []).filter(r => (!region || r.region === region) && (!director || r.region_director_name === director)
    && `${r.name_he} ${r.region} ${r.bni_name}`.toLowerCase().includes(q.trim().toLowerCase()))
  const free = groupsList.filter(g => !(rows || []).some(r => r.group_id === g.id))
  const doLink = async () => {
    if (!linking || !linkTo) return
    setErr('')
    const r = await api(`/api/owner/chapters/${linking.id}/link`, { method: 'POST', body: JSON.stringify({ group_id: Number(linkTo) }) })
    const d = await r.json().catch(() => ({}))
    if (!r.ok) { setErr(d.error || `HTTP ${r.status}`); return }
    setLinking(null); setLinkTo(''); await load(); onLinked()
  }
  const th = 'px-3 py-2 text-start text-xs font-semibold text-gray-500'
  const input = 'border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-red-400'
  if (rows === null) return <div className="p-6 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div>
  return (
    <div className="space-y-3">
      <div className="flex gap-2 flex-wrap">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder={t('ui.dirSearch')} className={cn(input, 'flex-1 min-w-[10rem]')} />
        <select value={region} onChange={e => setRegion(e.target.value)} className={input}><option value="">{t('ui.dirAllRegions')}</option>{regions.map(x => <option key={x}>{x}</option>)}</select>
        <select value={director} onChange={e => setDirector(e.target.value)} className={input}><option value="">{t('ui.dirAllDirectors')}</option>{directors.map(x => <option key={x}>{x}</option>)}</select>
      </div>
      {rows.length === 0 ? <p className="text-sm text-gray-500 bg-white rounded-2xl p-4">{t('ui.dirEmpty')}</p> : (
        <div className="bg-white rounded-2xl shadow-sm overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gray-100">
              <th className={th}>{t('ui.groupName')}</th><th className={th}>{t('ui.dirRegion')}</th><th className={th}>{t('ui.dirMeeting')}</th>
              <th className={th}>{t('ui.meetingFormat')}</th><th className={th}>{t('ui.dirChair')}</th><th className={th}>{t('ui.dirTreasurer')}</th><th className={th}>{t('ui.dirCreated')}</th><th />
            </tr></thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.id} className="border-b border-gray-50 align-top">
                  <td className="px-3 py-2 font-medium text-gray-900">{r.name_he}</td>
                  <td className="px-3 py-2 text-gray-600">{r.region}</td>
                  <td className="px-3 py-2 text-gray-600 whitespace-nowrap">{r.meeting_weekday != null ? dayNames[r.meeting_weekday] : '—'} <span dir="ltr">{r.meeting_time || ''}</span></td>
                  <td className="px-3 py-2 text-gray-600">{r.meeting_type === 'zoom' ? 'Zoom' : r.meeting_type === 'offline' ? t('ui.offline') : '—'}</td>
                  <td className="px-3 py-2 text-gray-600">{person(r.chair_name, r.chair_phone)}</td>
                  <td className="px-3 py-2 text-gray-600">{person(r.treasurer_name, r.treasurer_phone)}</td>
                  <td className="px-3 py-2">{r.group_id ? <span className="text-green-700 text-xs font-semibold">{r.group_name}</span> : <span className="text-gray-400">—</span>}</td>
                  <td className="px-3 py-2">
                    {!r.group_id && <div className="flex gap-2 justify-end flex-wrap">
                      <button onClick={() => onCreate(r)} className="px-3 py-1.5 rounded-lg text-xs font-medium text-white" style={{ background: RED }}>{t('ui.dirCreate')}</button>
                      <button onClick={() => { setLinking(r); setLinkTo(''); setErr('') }} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200">{t('ui.dirLink')}</button>
                    </div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {linking && (
        <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4" onClick={() => setLinking(null)}>
          <div className="bg-white rounded-2xl p-5 w-full max-w-sm space-y-3" onClick={e => e.stopPropagation()}>
            <h2 className="text-lg font-bold text-gray-900">{t('ui.dirLink')}: {linking.name_he}</h2>
            <select value={linkTo} onChange={e => setLinkTo(e.target.value)} className={cn(input, 'w-full')}>
              <option value="">—</option>{free.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
            {err && <p className="text-sm text-red-600">{err}</p>}
            <div className="flex gap-2 justify-end">
              <button onClick={() => setLinking(null)} className="px-4 py-2 rounded-xl text-sm text-gray-600 hover:bg-gray-100">{t('ui.cgCancel')}</button>
              <button onClick={doLink} disabled={!linkTo} className="px-4 py-2 rounded-xl text-white text-sm font-semibold disabled:opacity-50" style={{ background: RED }}>{t('ui.dirLink')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// In the card of a group: the leadership of its chapter "according to the BNI site". Only a hint: nobody is created from it.
interface LeadPerson { name: string; phone: string; roles: string[]; status: 'create' | 'existing' | 'no_phone' | 'name_taken' | 'nothing'; add_roles: string[] }
interface LeadPlan { linked: boolean; people: LeadPerson[]; todo: number; created?: number; positioned?: number }

// "Enter the leadership": shows who would become a member with which position; nothing happens until the owner confirms.
function LeadershipModal({ gid, onClose, onDone }: { gid: number; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation()
  const [pl, setPl] = useState<LeadPlan | null>(null)
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState(false)
  useEffect(() => { api(`/api/owner/groups/${gid}/leadership`).then(r => r.json()).then(setPl).catch(() => setErr('Error')) }, [gid])
  const go = async () => {
    setBusy(true); setErr('')
    const r = await api(`/api/owner/groups/${gid}/leadership`, { method: 'POST', body: JSON.stringify({ confirm: true }) })
    const d = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setErr(d.error || `HTTP ${r.status}`); return }
    setPl(d); setDone(true); onDone()
  }
  const role = (k: string) => t(`ui.dirRole_${k}`)
  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl p-5 w-full max-w-lg space-y-3" onClick={e => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-gray-900">{t('ui.dirEnterLeadership')}</h2>
        {pl === null ? <Loader2 className="animate-spin text-gray-400" /> : (
          <>
            <ul className="space-y-2">
              {pl.people.map((p, i) => (
                <li key={i} className="text-sm border border-gray-100 rounded-xl px-3 py-2">
                  <div className="font-medium text-gray-900">{p.name} {p.phone && <span dir="ltr" className="text-gray-500 font-normal">+{p.phone}</span>}</div>
                  <div className="text-xs text-gray-500">{p.roles.map(role).join(', ')} — <span className={p.status === 'create' || p.status === 'existing' ? 'text-green-700' : 'text-amber-700'}>{t(`ui.dirLead_${p.status}`)}</span></div>
                </li>
              ))}
              {pl.people.length === 0 && <li className="text-sm text-gray-500">{t('ui.dirLeadNone')}</li>}
            </ul>
            <p className="text-xs text-amber-800 bg-amber-50 rounded-xl px-3 py-2">{t('ui.dirLeadWarn')}</p>
            {done && <p className="text-sm text-green-700">{t('ui.dirLeadDone', { created: pl.created ?? 0, positioned: pl.positioned ?? 0 })}</p>}
          </>
        )}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="flex gap-2 justify-end">
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-sm text-gray-600 hover:bg-gray-100">{done ? t('ui.dirClose') : t('ui.cgCancel')}</button>
          {!done && <button onClick={go} disabled={busy || !pl || pl.todo === 0} className="px-4 py-2 rounded-xl text-white text-sm font-semibold disabled:opacity-50" style={{ background: RED }}>
            {t('ui.dirLeadConfirm', { n: pl?.todo ?? 0 })}</button>}
        </div>
      </div>
    </div>
  )
}

function ChapterHint() {
  const { t } = useTranslation()
  const { current } = useGroups()
  const [c, setC] = useState<ChapterRow | null>(null)
  const [lead, setLead] = useState(false)
  const gid = current?.id
  useEffect(() => { if (gid) api(`/api/owner/groups/${gid}/chapter`).then(r => r.ok ? r.json() : null).then(setC).catch(() => {}) }, [gid])
  if (!c || !gid) return null
  const row = (label: string, n: string, p: string) => (n || p) ? <p className="text-sm text-gray-700"><span className="text-gray-400">{label}:</span> {person(n, p)}</p> : null
  return (
    <div className="bg-white rounded-2xl p-4 shadow-sm space-y-1">
      <p className="text-sm font-semibold text-gray-700">{t('ui.dirHintTitle')} <span className="text-xs font-normal text-gray-400">— {t('ui.dirHintSource')}</span></p>
      {row(t('ui.dirChair'), c.chair_name, c.chair_phone)}
      {row(t('ui.dirVice'), c.vice_name, c.vice_phone)}
      {row(t('ui.dirTreasurer'), c.treasurer_name, c.treasurer_phone)}
      {row(t('ui.dirDirector'), c.region_director_name, c.region_director_phone)}
      <p className="text-xs text-gray-400 pt-1">{t('ui.dirHintNote')}</p>
      <button onClick={() => setLead(true)} className="mt-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-100 hover:bg-gray-200">{t('ui.dirEnterLeadership')}…</button>
      {lead && <LeadershipModal gid={gid} onClose={() => setLead(false)} onDone={() => {}} />}
    </div>
  )
}

function OwnerApp() {
  const [authed, setAuthed] = useState(() => !!localStorage.getItem(TOKEN_KEY))
  const [open, setOpen] = useState<{ group: OwnerGroupRow; section: Section } | null>(null)
  const logout = () => { localStorage.removeItem(TOKEN_KEY); selectedGroupId = ''; setOpen(null); setAuthed(false) }
  if (!authed) return <LoginScreen onLogin={() => setAuthed(true)} />
  if (open) {
    return <AdminApp key={open.group.id} owner={{ group: open.group, section: open.section, back: () => { selectedGroupId = ''; setOpen(null) } }} />
  }
  return <OwnerHome onLogout={logout} onOpen={(g, section) => { selectedGroupId = String(g.id); setOpen({ group: g, section }) }} />
}

export default function App() { return OWNER_PAGE ? <OwnerApp /> : <AdminApp /> }
