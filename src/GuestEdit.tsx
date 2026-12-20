// Task 21: an admin edits the data of a guest (button «Изменить» on the guest card). The texts are local to this file (ru / en / he).
import React, { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { X, Loader2 } from 'lucide-react'

type Api = (path: string, opts?: RequestInit) => Promise<Response>
export interface EditableGuest { id: string; name: string; phone: string; email: string; specialty: string; invitedBy: string; guest_type?: string; meetingDate: string; candidate_id?: number | null }
export interface GuestPatch { name: string; phone: string; specialty: string; email: string; invitedBy: string; guest_type: string; visitsAll?: number; visits12m?: number }

const D: Record<string, Record<string, string>> = {
  ru: { edit: 'Изменить', title: 'Данные гостя', name: 'Имя', phone: 'Телефон', phoneHint: 'Не обязателен. Формат 05X-XXXXXXX.', specialty: 'Профессия', email: 'E-mail', inviter: 'Приглашающий', bni: 'BNI', type: 'Тип', guest: 'Гость', sub: 'Замена',
    save: 'Сохранить', cancel: 'Отмена', history: 'История', historyEmpty: 'Изменений нет', dupWarn: 'Возможный дубль: этот телефон уже записан на ту же встречу:', dupConfirm: 'Всё равно сохранить', saved: 'Сохранено', error: 'Ошибка', groupPassword: 'пароль группы', consent: 'согласие на сообщения (снято при смене телефона)', locked: 'Запись кандидата ведёт процесс приёма' },
  en: { edit: 'Edit', title: 'Guest details', name: 'Name', phone: 'Phone', phoneHint: 'Optional. Format 05X-XXXXXXX.', specialty: 'Profession', email: 'E-mail', inviter: 'Inviter', bni: 'BNI', type: 'Type', guest: 'Guest', sub: 'Substitute',
    save: 'Save', cancel: 'Cancel', history: 'History', historyEmpty: 'No changes', dupWarn: 'Possible duplicate: this phone is already registered for the same meeting:', dupConfirm: 'Save anyway', saved: 'Saved', error: 'Error', groupPassword: 'group password', consent: 'consent to messages (removed when the phone changed)', locked: 'A candidate record is managed by the admission process' },
  he: { edit: 'עריכה', title: 'פרטי האורח', name: 'שם', phone: 'טלפון', phoneHint: 'לא חובה. פורמט 05X-XXXXXXX.', specialty: 'מקצוע', email: 'אימייל', inviter: 'מזמין', bni: 'BNI', type: 'סוג', guest: 'אורח', sub: 'ממלא מקום',
    save: 'שמירה', cancel: 'ביטול', history: 'היסטוריה', historyEmpty: 'אין שינויים', dupWarn: 'ייתכן כפל: הטלפון הזה כבר רשום לאותה פגישה:', dupConfirm: 'לשמור בכל זאת', saved: 'נשמר', error: 'שגיאה', groupPassword: 'סיסמת הקבוצה', consent: 'הסכמה להודעות (בוטלה בשינוי הטלפון)', locked: 'רשומת מועמד מנוהלת על ידי תהליך הקבלה' },
}
interface MemberLite { id: number; name: string; active: number }
interface Change { id: number; field: string; old_value: string; new_value: string; at: string; by: { kind: string; name?: string } }

export default function GuestEditModal({ api, guest, onClose, onSaved }: { api: Api; guest: EditableGuest; onClose: () => void; onSaved: (id: string, patch: GuestPatch, affected: { id: string; visitsAll?: number; visits12m?: number }[]) => void }) {
  const { i18n } = useTranslation()
  const L = D[i18n.language] || D.ru
  const [members, setMembers] = useState<MemberLite[]>([])
  const [f, setF] = useState({ name: guest.name, phone: guest.phone, specialty: guest.specialty || '', email: guest.email || '', inviter: 'bni', guest_type: guest.guest_type === 'sub' ? 'sub' : 'guest' })
  const [err, setErr] = useState(''); const [dup, setDup] = useState(''); const [busy, setBusy] = useState(false)
  const [hist, setHist] = useState<Change[] | null>(null)
  useEffect(() => {
    api('/api/members').then(r => r.ok ? r.json() : []).then((m: MemberLite[]) => {
      const act = m.filter(x => x.active)
      setMembers(act)
      const cur = act.find(x => x.name === guest.invitedBy)
      setF(x => ({ ...x, inviter: cur ? String(cur.id) : 'bni' }))
    })
  }, [api, guest.invitedBy])
  const set = (k: string, v: string) => setF(x => ({ ...x, [k]: v }))
  const save = async (confirm = false) => {
    setErr(''); setBusy(true)
    try {
      const r = await api(`/api/guests/${guest.id}`, { method: 'PUT', body: JSON.stringify({ ...f, confirm_duplicate: confirm }) })
      const j = await r.json().catch(() => ({}))
      if (r.status === 409 && j.code_name === 'possible_duplicate') { setDup(j.who || ''); return }
      if (!r.ok) { setErr(j.error || L.error); return }
      setDup('')
      const g = j.guest || {}
      onSaved(guest.id, { name: g.name, phone: g.phone, specialty: g.specialty, email: g.email, invitedBy: g.invitedBy, guest_type: g.guest_type, visitsAll: g.visitsAll, visits12m: g.visits12m }, j.affected || [])
      onClose()
    } finally { setBusy(false) }
  }
  const showHistory = async () => { const r = await api(`/api/guests/${guest.id}/changes`); setHist(r.ok ? await r.json() : []) }
  const label = 'text-xs text-gray-500 block'
  const inp = 'border border-gray-300 rounded-lg px-2 py-1.5 text-sm w-full'
  const who = (c: Change) => (c.by.kind === 'admin' ? c.by.name : c.by.kind === 'group_password' ? L.groupPassword : c.by.kind)
  const locked = !!guest.candidate_id
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-start md:items-center justify-center p-2 md:p-6 overflow-y-auto" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-4 md:p-6 my-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between mb-3"><h2 className="text-lg font-bold text-gray-900">{L.title}</h2><button onClick={onClose} className="text-gray-400"><X size={20} /></button></div>
        {locked && <p className="text-sm text-amber-700 mb-2">{L.locked}</p>}
        <div className="grid gap-3">
          <label className={label}>{L.name}<input className={inp} value={f.name} disabled={locked} onChange={e => set('name', e.target.value)} /></label>
          <label className={label}>{L.phone}<input className={inp} dir="ltr" value={f.phone} disabled={locked} onChange={e => set('phone', e.target.value)} /><span className="text-[11px] text-gray-400">{L.phoneHint}</span></label>
          <label className={label}>{L.specialty}<input className={inp} value={f.specialty} disabled={locked} onChange={e => set('specialty', e.target.value)} /></label>
          <label className={label}>{L.email}<input className={inp} dir="ltr" value={f.email} disabled={locked} onChange={e => set('email', e.target.value)} /></label>
          <label className={label}>{L.inviter}
            <select className={inp} value={f.inviter} disabled={locked} onChange={e => set('inviter', e.target.value)}>
              <option value="bni">{L.bni}</option>{members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select></label>
          <label className={label}>{L.type}
            <select className={inp} value={f.guest_type} disabled={locked} onChange={e => set('guest_type', e.target.value)}>
              <option value="guest">{L.guest}</option><option value="sub">{L.sub}</option></select></label>
        </div>
        {dup && (
          <div className="mt-3 rounded-lg bg-amber-50 border border-amber-200 p-2 text-sm text-amber-800">
            {L.dupWarn} <b>{dup}</b>
            <div className="mt-2"><button disabled={busy} onClick={() => save(true)} className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-sm">{L.dupConfirm}</button></div>
          </div>
        )}
        {err && <p className="text-sm text-red-600 mt-2">{err}</p>}
        <div className="flex flex-wrap items-center gap-2 mt-4">
          <button disabled={busy || locked} onClick={() => save(false)} className="px-4 py-2 rounded-xl text-sm font-medium bg-red-600 text-white disabled:opacity-40">{busy ? <Loader2 size={14} className="animate-spin" /> : L.save}</button>
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-sm bg-gray-100">{L.cancel}</button>
          <button onClick={showHistory} className="ml-auto text-xs text-blue-700 underline">{L.history}</button>
        </div>
        {hist && (
          <ul className="mt-3 text-xs text-gray-600 space-y-1 max-h-48 overflow-y-auto">
            {hist.length === 0 && <li>{L.historyEmpty}</li>}
            {hist.map(c => <li key={c.id}>{new Date(c.at).toLocaleString()} · {who(c)} · {c.field === 'consent' ? L.consent : <>{c.field}: <span dir="ltr">{c.old_value || '—'} → {c.new_value || '—'}</span></>}</li>)}
          </ul>
        )}
      </div>
    </div>
  )
}
