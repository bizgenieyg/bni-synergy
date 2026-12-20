// Tab «Приём участников» (task 20): applications and candidates, the checklist of a candidate, the archive and the constructor.
// The texts are local to this file (ru / en / he); Hebrew is a draft, see docs/he-review.md.
import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, Plus, Trash2, X, Check, ChevronDown, ChevronUp, Copy } from 'lucide-react'

type Api = (path: string, opts?: RequestInit) => Promise<Response>

const D: Record<string, Record<string, string>> = {
  ru: {
    tab: 'Приём участников', work: 'В работе', archive: 'Архив', constructor: 'Чек-лист', empty: 'Нет заявок', st_applicant: 'Заявка', st_candidate: 'Кандидат', st_stopped: 'Прекращён', st_rejected: 'Отклонён', st_done: 'Вступил',
    progress: '{{a}} из {{b}}', overdue: 'просрочено: {{n}}', ceremony: 'День приёма', mentor: 'Наставник', none: '—', accept: 'Принять', reject: 'Отклонить', stop: 'Прекратить процесс', restore: 'Вернуть в работу',
    join: 'Засчитать вступление вручную', reason: 'Причина', confirmReject: 'Отклонить заявку? Приглашения прекратятся, кандидату ничего не отправится.', confirmJoin: 'Засчитать вступление вручную? Кандидат станет участником.',
    who: 'Ответственный', due: 'Срок', done: 'Выполнено', mark: 'Отметить', unmark: 'Снять отметку', link: 'Ссылка на страницу кандидата', guestLink: 'Ссылка для гостей кандидата', copy: 'Скопировано',
    guests: 'Гости кандидата', history: 'История', messages: 'Сообщения', chooseDay: 'Выберите день', chooseMentor: 'Выберите наставника', chooseFn: 'Выберите функцию', save: 'Сохранить', cancel: 'Отмена',
    applied: 'Заявка принята', apply: 'Подал заявку', applyConfirm: 'Подал заявку? Гость станет заявителем: его будут записывать на каждую встречу от имени «BNI».', waiting: 'ждёт наставника', noResp: 'нет ответственного', notDone: 'не выполнено',
    addStage: 'Добавить этап', addStep: 'Добавить строку', rename: 'Переименовать', del: 'Удалить', delStage: 'Удалить этап', delSteps: 'Удалить строки этапа', moveSteps: 'Перенести строки в другой этап', reset: 'Сбросить к шаблону регламента',
    resetConfirm: 'Сбросить чек-лист к шаблону регламента? Ваши правки пропадут. Идущие процессы не изменятся.', links: 'Ссылки для нового участника', addLink: 'Добавить ссылку', title: 'Название', url: 'Адрес', action: 'Действие', subitems: 'Подпункты (по одному в строке)',
    respType: 'Ответственный', r_position: 'Должность', r_head: 'Глава должности', r_mentor: 'Наставник', r_candidate: 'Кандидат', r_member: 'Участник', r_none: 'Никто', timing: 'Когда', t_approval: 'При принятии', t_before: 'За N дней до дня приёма', t_after: 'После вступления (+N дней)',
    sendDays: 'Дней (N)', dueDays: 'Срок, дней (пусто — без срока)', recipients: 'Получатели', rc_responsible: 'Ответственный', rc_candidate: 'Кандидат', rc_admins: 'Админы', rc_coordinator: 'Куратор приёма', message: 'Текст сообщения', preview: 'Предпросмотр', test: 'Отправить тест себе',
    input: 'Выбор при выполнении', i_none: 'нет', i_ceremony_day: 'день приёма', i_mentor: 'наставник', i_position: 'функция', auto: 'Автоправило', a_none: 'нет', a_two_guests: 'гости кандидата (по настройке)', saved: 'Сохранено', stageWord: 'Этап', moveUp: 'Выше', moveDown: 'Ниже', sent: 'Отправлено', error: 'Ошибка',
    startProc: 'Запустить процесс для участника', readOnlyHint: 'Только просмотр',
    st_link_sent: 'Ссылка отправлена', st_applied: 'Заявка подана', st_review: 'Проверка', send: 'Послать заявку', sendHint: 'Начните вводить имя или телефон: подсказки из истории гостей группы.', fName: 'Имя', fPhone: 'Телефон', submit: 'Отправить',
    sentBy: 'Послал', review: 'Проверка началась', pickOne: 'Найдено несколько — выберите', noConsent: 'Нет согласия на сообщения — отправка невозможна', alreadyIs: 'Уже есть:', appUrl: 'Ссылка на заявку BNI группы', appUrlHint: 'Без этой ссылки кнопка «Послать заявку» недоступна.',
    appUrlMissing: 'Ссылка на заявку BNI не задана (вкладка «Чек-лист»)', questionnaire: 'Анкета', plaqueName: 'Имя для таблички', plaqueProf: 'Сфера для таблички', referrers: 'Рекомендатели', photo: 'Фото', logo: 'Логотип', sentOk: 'Сообщения отправлены',
  },
  en: {
    tab: 'Admissions', work: 'In progress', archive: 'Archive', constructor: 'Checklist', empty: 'No applications', st_applicant: 'Applicant', st_candidate: 'Candidate', st_stopped: 'Stopped', st_rejected: 'Rejected', st_done: 'Joined',
    progress: '{{a}} of {{b}}', overdue: 'overdue: {{n}}', ceremony: 'Ceremony day', mentor: 'Mentor', none: '—', accept: 'Accept', reject: 'Reject', stop: 'Stop the process', restore: 'Return to work',
    join: 'Count the joining by hand', reason: 'Reason', confirmReject: 'Reject the application? Invitations stop, nothing is sent to the candidate.', confirmJoin: 'Count the joining by hand? The candidate becomes a member.',
    who: 'Responsible', due: 'Deadline', done: 'Done', mark: 'Mark', unmark: 'Remove mark', link: 'Candidate page link', guestLink: 'Guest link of the candidate', copy: 'Copied',
    guests: 'Guests of the candidate', history: 'History', messages: 'Messages', chooseDay: 'Choose a day', chooseMentor: 'Choose a mentor', chooseFn: 'Choose a function', save: 'Save', cancel: 'Cancel',
    applied: 'Application accepted', apply: 'Applied', applyConfirm: 'Mark as applied? The guest becomes an applicant and is registered for every meeting as "BNI".', waiting: 'waits for a mentor', noResp: 'nobody responsible', notDone: 'not done',
    addStage: 'Add a stage', addStep: 'Add a row', rename: 'Rename', del: 'Delete', delStage: 'Delete the stage', delSteps: 'Delete the rows of the stage', moveSteps: 'Move the rows to another stage', reset: 'Reset to the regulation template',
    resetConfirm: 'Reset the checklist to the regulation template? Your edits are lost. Running processes stay as they are.', links: 'Links for the new member', addLink: 'Add a link', title: 'Title', url: 'Address', action: 'Action', subitems: 'Sub-items (one per line)',
    respType: 'Responsible', r_position: 'Position', r_head: 'Head of a position', r_mentor: 'Mentor', r_candidate: 'Candidate', r_member: 'Member', r_none: 'Nobody', timing: 'When', t_approval: 'On approval', t_before: 'N days before the ceremony', t_after: 'After joining (+N days)',
    sendDays: 'Days (N)', dueDays: 'Deadline, days (empty = none)', recipients: 'Recipients', rc_responsible: 'Responsible', rc_candidate: 'Candidate', rc_admins: 'Admins', rc_coordinator: 'Admission coordinator', message: 'Message text', preview: 'Preview', test: 'Send a test to myself',
    input: 'Choice when done', i_none: 'none', i_ceremony_day: 'ceremony day', i_mentor: 'mentor', i_position: 'function', auto: 'Automatic rule', a_none: 'none', a_two_guests: 'guests of the candidate (by setting)', saved: 'Saved', stageWord: 'Stage', moveUp: 'Up', moveDown: 'Down', sent: 'Sent', error: 'Error',
    startProc: 'Start a process for a member', readOnlyHint: 'View only',
    st_link_sent: 'Link sent', st_applied: 'Applied', st_review: 'Review', send: 'Send application link', sendHint: 'Start typing a name or a phone: hints come from the guest history of the group.', fName: 'Name', fPhone: 'Phone', submit: 'Send',
    sentBy: 'Sent by', review: 'Review started', pickOne: 'Several found: choose', noConsent: 'No consent to messages: cannot send', alreadyIs: 'Already exists:', appUrl: 'BNI application link of the group', appUrlHint: 'Without it the button "Send application link" is not available.',
    appUrlMissing: 'The BNI application link is not set (tab "Checklist")', questionnaire: 'Questionnaire', plaqueName: 'Name for the plaque', plaqueProf: 'Profession for the plaque', referrers: 'Referrers', photo: 'Photo', logo: 'Logo', sentOk: 'Messages sent',
  },
  he: {
    tab: 'קבלת חברים', work: 'בתהליך', archive: 'ארכיון', constructor: 'צ׳ק-ליסט', empty: 'אין בקשות', st_applicant: 'מבקש', st_candidate: 'מועמד', st_stopped: 'הופסק', st_rejected: 'נדחה', st_done: 'הצטרף',
    progress: '{{a}} מתוך {{b}}', overdue: 'באיחור: {{n}}', ceremony: 'יום הקבלה', mentor: 'חונך', none: '—', accept: 'לאשר', reject: 'לדחות', stop: 'להפסיק את התהליך', restore: 'להחזיר לטיפול',
    join: 'לספור הצטרפות ידנית', reason: 'סיבה', confirmReject: 'לדחות את הבקשה? ההזמנות יופסקו ולמועמד לא יישלח דבר.', confirmJoin: 'לספור הצטרפות ידנית? המועמד יהפוך לחבר.',
    who: 'אחראי', due: 'מועד אחרון', done: 'בוצע', mark: 'לסמן', unmark: 'לבטל סימון', link: 'קישור לדף המועמד', guestLink: 'קישור אורחים של המועמד', copy: 'הועתק',
    guests: 'אורחי המועמד', history: 'היסטוריה', messages: 'הודעות', chooseDay: 'בחרו יום', chooseMentor: 'בחרו חונך', chooseFn: 'בחרו תפקיד', save: 'שמירה', cancel: 'ביטול',
    applied: 'הבקשה התקבלה', apply: 'הגיש בקשה', applyConfirm: 'להגדיר כמי שהגיש בקשה? האורח יירשם לכל מפגש בשם "BNI".', waiting: 'ממתין לחונך', noResp: 'אין אחראי', notDone: 'לא בוצע',
    addStage: 'הוספת שלב', addStep: 'הוספת שורה', rename: 'שינוי שם', del: 'מחיקה', delStage: 'מחיקת שלב', delSteps: 'מחיקת שורות השלב', moveSteps: 'העברת השורות לשלב אחר', reset: 'איפוס לתבנית התקנון',
    resetConfirm: 'לאפס את הצ׳ק-ליסט לתבנית התקנון? השינויים יימחקו. תהליכים רצים לא ישתנו.', links: 'קישורים לחבר החדש', addLink: 'הוספת קישור', title: 'כותרת', url: 'כתובת', action: 'פעולה', subitems: 'תתי-סעיפים (שורה לכל סעיף)',
    respType: 'אחראי', r_position: 'תפקיד', r_head: 'יושב ראש תפקיד', r_mentor: 'חונך', r_candidate: 'מועמד', r_member: 'חבר', r_none: 'אף אחד', timing: 'מתי', t_approval: 'באישור', t_before: 'N ימים לפני יום הקבלה', t_after: 'אחרי ההצטרפות (+N ימים)',
    sendDays: 'ימים (N)', dueDays: 'מועד אחרון, ימים (ריק = ללא)', recipients: 'נמענים', rc_responsible: 'אחראי', rc_candidate: 'מועמד', rc_admins: 'מנהלים', rc_coordinator: 'רכז קבלה', message: 'נוסח ההודעה', preview: 'תצוגה מקדימה', test: 'שלח לי בדיקה',
    input: 'בחירה בעת הביצוע', i_none: 'ללא', i_ceremony_day: 'יום קבלה', i_mentor: 'חונך', i_position: 'תפקיד', auto: 'כלל אוטומטי', a_none: 'ללא', a_two_guests: 'אורחי המועמד (לפי הגדרה)', saved: 'נשמר', stageWord: 'שלב', moveUp: 'למעלה', moveDown: 'למטה', sent: 'נשלח', error: 'שגיאה',
    startProc: 'התחלת תהליך לחבר', readOnlyHint: 'צפייה בלבד',
    st_link_sent: 'נשלח קישור', st_applied: 'הבקשה הוגשה', st_review: 'בבדיקה', send: 'שליחת בקשה', sendHint: 'התחילו להקליד שם או טלפון: הצעות מהיסטוריית האורחים של הקבוצה.', fName: 'שם', fPhone: 'טלפון', submit: 'שליחה',
    sentBy: 'נשלח על ידי', review: 'הבדיקה החלה', pickOne: 'נמצאו כמה, בחרו', noConsent: 'אין הסכמה להודעות: לא ניתן לשלוח', alreadyIs: 'כבר קיים:', appUrl: 'קישור לבקשת BNI של הקבוצה', appUrlHint: 'בלי הקישור הכפתור "שליחת בקשה" לא זמין.',
    appUrlMissing: 'קישור הבקשה ל-BNI לא הוגדר (לשונית "צ׳ק-ליסט")', questionnaire: 'שאלון', plaqueName: 'שם לשלט', plaqueProf: 'תחום לשלט', referrers: 'ממליצים', photo: 'תמונה', logo: 'לוגו', sentOk: 'ההודעות נשלחו',
  },
}
function useL() {
  const { i18n } = useTranslation()
  const lang = D[i18n.language] ? i18n.language : 'ru'
  return (k: string, o?: Record<string, string | number>) => {
    let s = D[lang][k] ?? D.ru[k] ?? k
    if (o) for (const [a, b] of Object.entries(o)) s = s.split(`{{${a}}}`).join(String(b))
    return s
  }
}

interface Cand {
  id: number; status: string; name: string; phone: string; profession: string; ceremony_date: string | null; mentor_member_id: number | null; mentor_name: string
  sent_by_name?: string; stage: string; done: number; total: number; overdue: number; member_id: number | null; stop_reason: string | null; archive_reason: string | null; archived_at: string | null
}
interface StepOut {
  id: number; stage_title: string; action: string; subitems: string[]; subdone: boolean[]; resp_type: string; responsible: string[]; waiting_mentor: boolean; due_days: number | null
  input_type: string; input_default: string; value: string; due_date: string | null; no_responsible: boolean; done_at: string | null; done_by: string | null; not_done: boolean; overdue: boolean; mine: boolean
}
interface Detail extends Cand {
  email: string; name_he?: string; birthday?: string; whatsapp?: string; photo?: string | null; logo?: string | null; plaque_name?: string; plaque_profession?: string; referrers?: string; profile_saved?: boolean; page_link: string; guest_link: string; meeting_days: string[]; steps: StepOut[]; events: { at: string; actor: string; kind: string; text: string }[]
  messages: { id: number; kind: string; to_name: string; status: string; created_at: string; text: string }[]; guests: { id: string; name: string; meetingDate: string; confirmed: number }[]
}
interface MemberLite { id: number; name: string; active: number }
interface PosLite { code: string; name_ru: string; name_en: string; name_he: string; grants_admin: number }

const btn = 'px-3 py-1.5 rounded-xl text-sm font-medium'
const input = 'border border-gray-300 rounded-lg px-2 py-1.5 text-sm w-full'
const dmy = (d?: string | null) => d || ''

function Modal({ children, onClose, wide }: { children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-start md:items-center justify-center p-2 md:p-6 overflow-y-auto" onClick={onClose}>
      <div className={`bg-white rounded-2xl shadow-xl w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} p-4 md:p-6 my-4`} onClick={e => e.stopPropagation()}>{children}</div>
    </div>
  )
}

export default function AdmissionSection({ api, readOnly, isAdmin, focusId }: { api: Api; readOnly: boolean; isAdmin: boolean; focusId?: number | null }) {
  const l = useL()
  const [mode, setMode] = useState<'work' | 'archive' | 'constructor'>('work')
  const [rows, setRows] = useState<Cand[] | null>(null)
  const [open, setOpen] = useState<number | null>(focusId || null)
  const [sending, setSending] = useState(false)
  const [appUrl, setAppUrl] = useState<string | null>(null)
  useEffect(() => { api('/api/admission/settings').then(r => r.ok ? r.json() : null).then(j => setAppUrl(j ? j.application_url : '')) }, [api, sending])
  const load = useCallback(async () => {
    const r = await api(`/api/admission/candidates${mode === 'archive' ? '?archive=1' : ''}`)
    if (r.ok) setRows(await r.json())
  }, [api, mode])
  useEffect(() => { if (mode !== 'constructor') { setRows(null); load() } }, [load, mode])
  useEffect(() => { if (focusId) setOpen(focusId) }, [focusId])
  const tabBtn = (m: typeof mode, label: string) => (
    <button onClick={() => setMode(m)} className={`${btn} ${mode === m ? 'bg-gray-900 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}>{label}</button>
  )
  return (
    <div className="space-y-4 max-w-5xl">
      <h1 className="text-2xl font-bold text-gray-900">{l('tab')}</h1>
      <div className="flex flex-wrap gap-2 items-center">
        <button disabled={appUrl === ''} title={appUrl === '' ? l('appUrlMissing') : ''} onClick={() => setSending(true)} className={`${btn} bg-red-600 text-white disabled:opacity-40`}>{l('send')}</button>
        {tabBtn('work', l('work'))}{tabBtn('archive', l('archive'))}{isAdmin && tabBtn('constructor', l('constructor'))}
      </div>
      {mode === 'constructor' ? <Constructor api={api} /> : (
        <div className="bg-white rounded-2xl shadow-sm overflow-hidden">
          {rows === null ? <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div>
            : rows.length === 0 ? <p className="p-6 text-sm text-gray-500">{l('empty')}</p>
            : rows.map(c => (
              <button key={c.id} onClick={() => setOpen(c.id)} className="w-full text-start px-4 py-3 border-b border-gray-50 hover:bg-gray-50 flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-medium text-gray-900 min-w-[10rem]">{c.name}</span>
                <span className={`text-xs px-2 py-0.5 rounded-full ${c.status === 'candidate' ? 'bg-green-100 text-green-700' : ['link_sent', 'applied', 'review'].includes(c.status) ? 'bg-blue-100 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>{l(`st_${c.status}`)}</span>
                {c.sent_by_name && <span className="text-xs text-gray-500">{l('sentBy')}: {c.sent_by_name}</span>}
                {c.stage && <span className="text-xs text-gray-500">{c.stage}</span>}
                {c.ceremony_date && <span className="text-xs text-gray-600">{l('ceremony')}: {c.ceremony_date}</span>}
                {c.mentor_name && <span className="text-xs text-gray-600">{l('mentor')}: {c.mentor_name}</span>}
                {c.total > 0 && <span className="text-xs text-gray-600">{l('progress', { a: c.done, b: c.total })}</span>}
                {c.overdue > 0 && <span className="text-xs font-semibold text-red-600">{l('overdue', { n: c.overdue })}</span>}
                {c.stop_reason && <span className="text-xs text-gray-500">{c.stop_reason}</span>}
              </button>
            ))}
        </div>
      )}
      {sending && <SendModal api={api} onClose={() => setSending(false)} onSent={id => { setSending(false); load(); setOpen(id) }} />}
      {open !== null && <CandidateModal api={api} id={open} readOnly={readOnly} isAdmin={isAdmin} onClose={() => { setOpen(null); load() }} onChanged={load} />}
    </div>
  )
}

function CandidateModal({ api, id, readOnly, isAdmin, onClose, onChanged }: { api: Api; id: number; readOnly: boolean; isAdmin: boolean; onClose: () => void; onChanged: () => void }) {
  const l = useL()
  const { i18n } = useTranslation()
  const [d, setD] = useState<Detail | null>(null)
  const [err, setErr] = useState('')
  const [members, setMembers] = useState<MemberLite[]>([])
  const [positions, setPositions] = useState<PosLite[]>([])
  const [reason, setReason] = useState<string | null>(null)
  const [toast, setToast] = useState('')
  const load = useCallback(async () => { const r = await api(`/api/admission/candidates/${id}`); if (r.ok) setD(await r.json()) }, [api, id])
  useEffect(() => {
    load()
    api('/api/members').then(r => r.ok ? r.json() : []).then((m: MemberLite[]) => setMembers(m.filter(x => x.active)))
    api('/api/positions').then(r => r.ok ? r.json() : { positions: [] }).then(j => setPositions((j.positions || []).filter((p: PosLite) => !p.grants_admin)))
  }, [api, load])
  const act = async (path: string, method = 'POST', body?: unknown) => {
    setErr('')
    const r = await api(`/api/admission/candidates/${id}${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { setErr(j.error || l('error')); return false }
    await load(); onChanged(); return true
  }
  const copy = (s: string) => { navigator.clipboard?.writeText(s); setToast(l('copy')); setTimeout(() => setToast(''), 1500) }
  const pname = (p: PosLite) => (i18n.language === 'he' ? p.name_he : i18n.language === 'en' ? p.name_en : p.name_ru) || p.name_ru
  if (!d) return <Modal onClose={onClose}><div className="p-8 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div></Modal>
  const live = !d.archived_at
  const editable = !readOnly || true            // the server decides; the group password may mark and decide
  const stages = d.steps.reduce<{ title: string; steps: StepOut[] }[]>((acc, s) => {
    const last = acc[acc.length - 1]
    if (last && last.title === s.stage_title) last.steps.push(s); else acc.push({ title: s.stage_title, steps: [s] })
    return acc
  }, [])
  return (
    <Modal onClose={onClose} wide>
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <h2 className="text-lg font-bold text-gray-900">{d.name}</h2>
          <p className="text-xs text-gray-500">{d.phone}{d.profession ? ` · ${d.profession}` : ''} · {l(`st_${d.status}`)}{d.stop_reason ? ` · ${d.stop_reason}` : ''}</p>
        </div>
        <button onClick={onClose} className="text-gray-400 hover:text-gray-600"><X size={20} /></button>
      </div>
      {err && <p className="text-sm text-red-600 mb-2">{err}</p>}
      {toast && <p className="text-xs text-green-700 mb-2">{toast}</p>}
      {live && (
        <div className="flex flex-wrap gap-2 mb-4">
          {['applied', 'link_sent'].includes(d.status) && (d.status === 'applied' || isAdmin) && <button className={`${btn} bg-blue-600 text-white`} onClick={() => act('/review')}>{l('review')}</button>}
          {['applied', 'review'].includes(d.status) && <button className={`${btn} bg-green-600 text-white`} onClick={() => act('/accept')}>{l('accept')}</button>}
          {['link_sent', 'applied', 'review'].includes(d.status) && <button className={`${btn} bg-red-50 text-red-700`} onClick={() => { if (window.confirm(l('confirmReject'))) act('/reject') }}>{l('reject')}</button>}
          {['link_sent', 'applied', 'review', 'candidate'].includes(d.status) && <button className={`${btn} bg-red-50 text-red-700`} onClick={() => setReason('')}>{l('stop')}</button>}
          {d.status === 'candidate' && isAdmin && <button className={`${btn} bg-gray-100 text-gray-700`} onClick={() => { if (window.confirm(l('confirmJoin'))) act('/join') }}>{l('join')}</button>}
        </div>
      )}
      {!live && isAdmin && <button className={`${btn} bg-gray-900 text-white mb-4`} onClick={async () => { if (await act('/restore')) onClose() }}>{l('restore')}</button>}
      {reason !== null && (
        <div className="mb-4 flex gap-2">
          <input className={input} placeholder={l('reason')} value={reason} onChange={e => setReason(e.target.value)} autoFocus />
          <button className={`${btn} bg-red-600 text-white`} onClick={async () => { if (await act('/stop', 'POST', { reason })) setReason(null) }}>{l('stop')}</button>
          <button className={`${btn} bg-gray-100`} onClick={() => setReason(null)}>{l('cancel')}</button>
        </div>
      )}
      {d.status === 'candidate' && live && (
        <div className="grid md:grid-cols-2 gap-3 mb-4">
          <label className="text-xs text-gray-500">{l('ceremony')}
            <select className={input} value={d.ceremony_date || ''} onChange={e => e.target.value && act('/ceremony', 'PUT', { date: e.target.value })}>
              <option value="">{l('chooseDay')}</option>
              {d.meeting_days.map(x => <option key={x} value={x}>{x}</option>)}
              {d.ceremony_date && !d.meeting_days.includes(d.ceremony_date) && <option value={d.ceremony_date}>{d.ceremony_date}</option>}
            </select>
          </label>
          <label className="text-xs text-gray-500">{l('mentor')}
            <select className={input} value={d.mentor_member_id || ''} onChange={e => e.target.value && act('/mentor', 'PUT', { memberId: Number(e.target.value) })}>
              <option value="">{l('chooseMentor')}</option>
              {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <button className="text-xs text-blue-700 flex items-center gap-1 text-start" onClick={() => copy(d.page_link)}><Copy size={12} /> {l('link')}</button>
          <button className="text-xs text-blue-700 flex items-center gap-1 text-start" onClick={() => copy(d.guest_link)}><Copy size={12} /> {l('guestLink')}</button>
        </div>
      )}
      {(d.profile_saved || d.photo || d.logo) && (
        <div className="mb-4 rounded-xl border border-gray-100 p-3 text-sm">
          <h3 className="text-sm font-bold text-gray-800 mb-2">{l('questionnaire')}</h3>
          <div className="flex gap-3 items-start">
            {d.photo && <img src={d.photo} alt="" className="w-16 h-16 rounded-lg object-cover" />}
            {d.logo && <img src={d.logo} alt="" className="w-16 h-16 rounded-lg object-contain bg-gray-50" />}
            <div className="text-xs text-gray-700 space-y-0.5">
              <div>{l('plaqueName')}: {d.plaque_name || '—'}</div><div>{l('plaqueProf')}: {d.plaque_profession || '—'}</div>
              {d.email && <div>{d.email}</div>}{d.birthday && <div>{d.birthday}</div>}{d.whatsapp && <div dir="ltr">{d.whatsapp}</div>}{d.referrers && <div>{l('referrers')}: <span dir="ltr">{d.referrers}</span></div>}
            </div>
          </div>
        </div>
      )}
      {stages.map(st => (
        <div key={st.title} className="mb-4">
          <h3 className="text-sm font-bold text-gray-800 mb-1">{st.title}</h3>
          <div className="space-y-1">
            {st.steps.map(s => (
              <div key={s.id} className={`rounded-xl border px-3 py-2 ${s.done_at ? 'bg-green-50 border-green-100' : s.overdue ? 'bg-red-50 border-red-200' : 'bg-white border-gray-100'}`}>
                <div className="flex items-start gap-2">
                  <button disabled={!live || (s.mine && !isAdmin) || (!!s.done_at && !isAdmin)} title={s.done_at ? l('unmark') : l('mark')}
                    onClick={() => act(`/steps/${s.id}/done`, s.done_at ? 'DELETE' : 'POST')}
                    className={`mt-0.5 w-5 h-5 rounded border flex items-center justify-center shrink-0 ${s.done_at ? 'bg-green-600 border-green-600 text-white' : 'border-gray-300'} disabled:opacity-50`}>
                    {s.done_at && <Check size={14} />}
                  </button>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-gray-900">{s.action}</p>
                    {s.subitems.length > 0 && (
                      <ul className="mt-1 space-y-0.5">
                        {s.subitems.map((t, i) => (
                          <li key={i} className="flex items-center gap-2 text-xs text-gray-700">
                            <input type="checkbox" checked={!!s.subdone[i]} disabled={!live || (!!s.subdone[i] && !isAdmin)}
                              onChange={e => act(`/steps/${s.id}/sub`, 'POST', { index: i, checked: e.target.checked })} />{t}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="text-xs text-gray-500 mt-1">
                      {l('who')}: {s.resp_type === 'candidate' ? l('r_candidate') : s.waiting_mentor ? l('waiting') : s.no_responsible ? l('noResp') : (s.responsible.join(', ') || l('none'))}
                      {s.due_date ? ` · ${l('due')}: ${dmy(s.due_date)}` : ''}
                      {s.done_at ? ` · ${l('done')}: ${s.done_by || ''}, ${new Date(s.done_at).toLocaleString()}` : ''}
                      {s.not_done ? ` · ${l('notDone')}` : ''}
                    </p>
                    {s.input_type === 'position' && live && !s.done_at && d.status === 'done' && (
                      <select className={`${input} mt-1`} value="" onChange={e => e.target.value && act(`/steps/${s.id}/position`, 'PUT', { code: e.target.value })}>
                        <option value="">{l('chooseFn')}</option>
                        {positions.map(p => <option key={p.code} value={p.code}>{pname(p)}</option>)}
                      </select>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {d.guests.length > 0 && (
        <div className="mb-3"><h3 className="text-sm font-bold text-gray-800 mb-1">{l('guests')}</h3>
          <p className="text-xs text-gray-600">{d.guests.filter(g => g.meetingDate !== undefined).map(g => `${g.name} (${g.meetingDate}${g.confirmed === -1 ? ', ✗' : ''})`).join('; ')}</p></div>
      )}
      <details className="text-xs text-gray-600"><summary className="cursor-pointer font-semibold">{l('history')}</summary>
        <ul className="mt-1 space-y-0.5">{d.events.map((e, i) => <li key={i}>{new Date(e.at).toLocaleString()} · {e.actor} · {e.text || e.kind}</li>)}</ul></details>
      <details className="text-xs text-gray-600 mt-1"><summary className="cursor-pointer font-semibold">{l('messages')}</summary>
        <ul className="mt-1 space-y-0.5">{d.messages.map(m => <li key={m.id}>{new Date(m.created_at).toLocaleString()} · {m.to_name} · {m.kind} · {m.status}</li>)}</ul></details>
    </Modal>
  )
}

// ─── "Послать заявку": a name OR a phone with hints from the guest history ───
interface Hint { name: string; phone: string; consent: boolean; owner: string | null }
function SendModal({ api, onClose, onSent }: { api: Api; onClose: () => void; onSent: (id: number) => void }) {
  const l = useL()
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [hints, setHints] = useState<Hint[]>([])
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [warn, setWarn] = useState('')
  const lookup = async (q: string, from: 'name' | 'phone') => {
    if (q.trim().length < 2) { setHints([]); return }
    const r = await api(`/api/admission/suggest?q=${encodeURIComponent(q)}`)
    const list: Hint[] = r.ok ? await r.json() : []
    setHints(list)
    if (list.length === 1 && from === 'phone' && list[0].phone.endsWith(q.replace(/\D/g, '').replace(/^0+/, '')) && q.replace(/\D/g, '').length >= 9) pick(list[0])
  }
  const pick = (h: Hint) => { setName(h.name); setPhone(h.phone); setHints([]); setWarn(h.owner ? `${l('alreadyIs')} ${h.owner}` : h.consent ? '' : l('noConsent')) }
  const submit = async () => {
    setErr(''); setBusy(true)
    try {
      const r = await api('/api/admission/send', { method: 'POST', body: JSON.stringify({ name, phone }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) setErr(j.code_name === 'no_consent' ? l('noConsent') : j.code_name === 'application_url_missing' ? l('appUrlMissing') : (j.error || l('error'))); else onSent(j.id)
    } finally { setBusy(false) }
  }
  return (
    <Modal onClose={onClose}>
      <h2 className="text-lg font-bold mb-1">{l('send')}</h2>
      <p className="text-xs text-gray-500 mb-3">{l('sendHint')}</p>
      <label className="text-xs text-gray-500 block">{l('fName')}
        <input className={input} value={name} autoFocus onChange={e => { setName(e.target.value); setWarn(''); lookup(e.target.value, 'name') }} /></label>
      <label className="text-xs text-gray-500 block mt-2">{l('fPhone')}
        <input className={input} dir="ltr" value={phone} onChange={e => { setPhone(e.target.value); setWarn(''); lookup(e.target.value, 'phone') }} /></label>
      {hints.length > 0 && (
        <div className="mt-2 border border-gray-200 rounded-lg divide-y divide-gray-100">
          <p className="text-xs text-gray-500 px-2 py-1">{hints.length > 1 ? l('pickOne') : ''}</p>
          {hints.map(h => (
            <button key={h.phone} onClick={() => pick(h)} className="w-full text-start px-2 py-1.5 text-sm hover:bg-gray-50 flex justify-between gap-2">
              <span>{h.name}</span><span dir="ltr" className="text-gray-500">{h.phone}{h.consent ? '' : ' ⚠'}</span></button>
          ))}
        </div>
      )}
      {warn && <p className="text-sm text-amber-700 mt-2">{warn}</p>}
      {err && <p className="text-sm text-red-600 mt-2">{err}</p>}
      <div className="flex gap-2 mt-4">
        <button disabled={busy || !phone.trim()} onClick={submit} className={`${btn} bg-red-600 text-white disabled:opacity-40`}>{l('submit')}</button>
        <button onClick={onClose} className={`${btn} bg-gray-100`}>{l('cancel')}</button>
      </div>
    </Modal>
  )
}

// ─── Constructor (admins) ──────────────────────────────────────────────

interface StepDef {
  id: number; stage_id: number; action: string; subitems: string[]; resp_type: string; resp_ref: string; timing: string; send_days: number; due_days: number | null
  recipients: string[]; message: string; input_type: string; input_default: string; auto_rule: string
}
interface StageDef { id: number; title: string; steps: StepDef[] }
interface LinkDef { id: number; title: string; url: string }

function Constructor({ api }: { api: Api }) {
  const l = useL()
  const { i18n } = useTranslation()
  const [data, setData] = useState<{ stages: StageDef[]; links: LinkDef[] } | null>(null)
  const [err, setErr] = useState('')
  const [edit, setEdit] = useState<{ stageId: number; step: StepDef | null } | null>(null)
  const [delStage, setDelStage] = useState<StageDef | null>(null)
  const [appUrl, setAppUrl] = useState('')
  const [members, setMembers] = useState<MemberLite[]>([])
  const [positions, setPositions] = useState<PosLite[]>([])
  const load = useCallback(async () => { const r = await api('/api/admission/checklist'); if (r.ok) setData(await r.json()) }, [api])
  useEffect(() => {
    load()
    api('/api/admission/settings').then(r => r.ok ? r.json() : null).then(j => j && setAppUrl(j.application_url))
    api('/api/members').then(r => r.ok ? r.json() : []).then((m: MemberLite[]) => setMembers(m.filter(x => x.active)))
    api('/api/positions').then(r => r.ok ? r.json() : { positions: [] }).then(j => setPositions(j.positions || []))
  }, [api, load])
  const call = async (path: string, method: string, body?: unknown) => {
    setErr('')
    const r = await api(`/api/admission${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { setErr(j.error || l('error')); return null }
    await load(); return j
  }
  const swap = (arr: number[], i: number, j: number) => { const a = [...arr]; [a[i], a[j]] = [a[j], a[i]]; return a }
  if (!data) return <div className="p-8 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div>
  const pname = (p: PosLite) => (i18n.language === 'he' ? p.name_he : i18n.language === 'en' ? p.name_en : p.name_ru) || p.name_ru
  const ids = data.stages.map(s => s.id)
  const arrow = 'p-1 text-gray-400 hover:text-gray-700 disabled:opacity-30'
  return (
    <div className="space-y-4">
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="bg-white rounded-2xl shadow-sm p-3">
        <h3 className="font-bold text-gray-900 mb-1">{l('appUrl')}</h3>
        <input className={input} dir="ltr" value={appUrl} placeholder="https://bni.co.il/iw/applicationregistration?chapterId=…" onChange={e => setAppUrl(e.target.value)} onBlur={() => call('/settings', 'PUT', { application_url: appUrl })} />
        <p className="text-xs text-gray-500 mt-1">{l('appUrlHint')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={`${btn} bg-gray-900 text-white flex items-center gap-1`} onClick={async () => { const t = window.prompt(l('stageWord')); if (t) call('/stages', 'POST', { title: t }) }}><Plus size={14} />{l('addStage')}</button>
        <button className={`${btn} bg-gray-100 text-gray-700`} onClick={() => { if (window.confirm(l('resetConfirm'))) call('/checklist/reset', 'POST', { confirm: true }) }}>{l('reset')}</button>
      </div>
      {data.stages.map((st, si) => (
        <div key={st.id} className="bg-white rounded-2xl shadow-sm p-3">
          <div className="flex items-center gap-1 mb-2">
            <button className={arrow} disabled={si === 0} onClick={() => call('/stages/order', 'PUT', { ids: swap(ids, si, si - 1) })} title={l('moveUp')}><ChevronUp size={16} /></button>
            <button className={arrow} disabled={si === ids.length - 1} onClick={() => call('/stages/order', 'PUT', { ids: swap(ids, si, si + 1) })} title={l('moveDown')}><ChevronDown size={16} /></button>
            <h3 className="font-bold text-gray-900 flex-1">{st.title}</h3>
            <button className="text-xs text-blue-700" onClick={() => { const t = window.prompt(l('rename'), st.title); if (t) call(`/stages/${st.id}`, 'PATCH', { title: t }) }}>{l('rename')}</button>
            <button className="text-gray-400 hover:text-red-600" onClick={() => setDelStage(st)} title={l('delStage')}><Trash2 size={15} /></button>
          </div>
          <div className="space-y-1">
            {st.steps.map((s, i) => (
              <div key={s.id} className="flex items-center gap-1 border border-gray-100 rounded-lg px-2 py-1.5">
                <button className={arrow} disabled={i === 0} onClick={() => call(`/stages/${st.id}/steps/order`, 'PUT', { ids: swap(st.steps.map(x => x.id), i, i - 1) })}><ChevronUp size={14} /></button>
                <button className={arrow} disabled={i === st.steps.length - 1} onClick={() => call(`/stages/${st.id}/steps/order`, 'PUT', { ids: swap(st.steps.map(x => x.id), i, i + 1) })}><ChevronDown size={14} /></button>
                <button className="flex-1 text-start text-sm text-gray-800" onClick={() => setEdit({ stageId: st.id, step: s })}>{s.action}
                  <span className="text-xs text-gray-400"> · {l(`r_${s.resp_type}`)}{s.resp_ref ? `: ${(() => { const p = positions.find(x => x.code === s.resp_ref); const m = members.find(x => String(x.id) === s.resp_ref); return p ? pname(p) : m ? m.name : s.resp_ref })()}` : ''} · {l(`t_${s.timing}`)}{s.timing !== 'approval' ? ` ${s.send_days}` : ''}</span></button>
                <button className="text-gray-400 hover:text-red-600" onClick={() => { if (window.confirm(s.action)) call(`/steps/${s.id}`, 'DELETE') }}><Trash2 size={14} /></button>
              </div>
            ))}
          </div>
          <button className="mt-2 text-xs text-blue-700 flex items-center gap-1" onClick={() => setEdit({ stageId: st.id, step: null })}><Plus size={12} />{l('addStep')}</button>
        </div>
      ))}
      <div className="bg-white rounded-2xl shadow-sm p-3">
        <h3 className="font-bold text-gray-900 mb-2">{l('links')}</h3>
        {data.links.map((k, i) => (
          <div key={k.id} className="flex items-center gap-1 mb-1">
            <button className={arrow} disabled={i === 0} onClick={() => call('/links/order', 'PUT', { ids: swap(data.links.map(x => x.id), i, i - 1) })}><ChevronUp size={14} /></button>
            <button className={arrow} disabled={i === data.links.length - 1} onClick={() => call('/links/order', 'PUT', { ids: swap(data.links.map(x => x.id), i, i + 1) })}><ChevronDown size={14} /></button>
            <input className={input} defaultValue={k.title} onBlur={e => e.target.value !== k.title && call(`/links/${k.id}`, 'PATCH', { title: e.target.value })} />
            <input className={input} defaultValue={k.url} onBlur={e => e.target.value !== k.url && call(`/links/${k.id}`, 'PATCH', { url: e.target.value })} />
            <button className="text-gray-400 hover:text-red-600" onClick={() => call(`/links/${k.id}`, 'DELETE')}><Trash2 size={14} /></button>
          </div>
        ))}
        <button className="text-xs text-blue-700 flex items-center gap-1 mt-1" onClick={async () => { const t = window.prompt(l('title')); const u = t && window.prompt(l('url'), 'https://'); if (t && u) call('/links', 'POST', { title: t, url: u }) }}><Plus size={12} />{l('addLink')}</button>
      </div>
      {delStage && (
        <Modal onClose={() => setDelStage(null)}>
          <h3 className="font-bold mb-3">{l('delStage')}: {delStage.title}</h3>
          <div className="space-y-2">
            <button className={`${btn} bg-red-50 text-red-700 w-full`} onClick={async () => { if (await call(`/stages/${delStage.id}`, 'DELETE', { mode: 'delete' })) setDelStage(null) }}>{l('delSteps')} ({delStage.steps.length})</button>
            {data.stages.filter(x => x.id !== delStage.id).map(x => (
              <button key={x.id} className={`${btn} bg-gray-100 text-gray-800 w-full text-start`} onClick={async () => { if (await call(`/stages/${delStage.id}`, 'DELETE', { mode: 'move', target: x.id })) setDelStage(null) }}>{l('moveSteps')} → {x.title}</button>
            ))}
          </div>
        </Modal>
      )}
      {edit && <StepEditor api={api} stages={data.stages} members={members} positions={positions} pname={pname} initial={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load() }} />}
    </div>
  )
}

function StepEditor({ api, stages, members, positions, pname, initial, onClose, onSaved }: {
  api: Api; stages: StageDef[]; members: MemberLite[]; positions: PosLite[]; pname: (p: PosLite) => string
  initial: { stageId: number; step: StepDef | null }; onClose: () => void; onSaved: () => void
}) {
  const l = useL()
  const s0 = initial.step
  const [f, setF] = useState({
    stage_id: initial.stageId, action: s0?.action || '', subitems: (s0?.subitems || []).join('\n'), resp_type: s0?.resp_type || 'position', resp_ref: s0?.resp_ref || '',
    timing: s0?.timing || 'approval', send_days: s0?.send_days ?? 0, due_days: s0?.due_days === null || s0?.due_days === undefined ? '' : String(s0.due_days),
    recipients: s0?.recipients || ['responsible'], message: s0?.message || '', input_type: s0?.input_type || '', input_default: s0?.input_default || '', auto_rule: s0?.auto_rule || '',
  })
  const [err, setErr] = useState(''); const [prev, setPrev] = useState(''); const [info, setInfo] = useState('')
  const set = (k: string, v: unknown) => setF(x => ({ ...x, [k]: v }))
  const RC = ['responsible', 'candidate', 'admins', 'coordinator']
  const toggleRc = (k: string) => set('recipients', f.recipients.includes(k) ? f.recipients.filter(x => x !== k) : [...f.recipients, k])
  const extra = f.recipients.filter(x => !RC.includes(x))
  const body = useMemo(() => ({
    stage_id: f.stage_id, action: f.action, subitems: f.subitems.split('\n').map(x => x.trim()).filter(Boolean), resp_type: f.resp_type, resp_ref: f.resp_ref, timing: f.timing,
    send_days: Number(f.send_days) || 0, due_days: f.due_days === '' ? null : Number(f.due_days), recipients: f.recipients, message: f.message, input_type: f.input_type, input_default: f.input_default, auto_rule: f.auto_rule,
  }), [f])
  const save = async () => {
    setErr('')
    const r = await api(s0 ? `/api/admission/steps/${s0.id}` : '/api/admission/steps', { method: s0 ? 'PATCH' : 'POST', body: JSON.stringify(body) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) setErr(j.error || l('error')); else onSaved()
  }
  const preview = async () => { const r = await api('/api/admission/preview', { method: 'POST', body: JSON.stringify({ message: f.message }) }); const j = await r.json().catch(() => ({})); setPrev(j.text || j.error || '') }
  const test = async () => { const r = await api('/api/admission/test', { method: 'POST', body: JSON.stringify({ message: f.message }) }); const j = await r.json().catch(() => ({})); setInfo(r.ok ? l('sent') : (j.error || l('error'))) }
  const lab = 'text-xs text-gray-500 block'
  return (
    <Modal onClose={onClose} wide>
      <div className="grid md:grid-cols-2 gap-3">
        <label className={`${lab} md:col-span-2`}>{l('action')}<textarea className={input} rows={2} value={f.action} onChange={e => set('action', e.target.value)} /></label>
        <label className={`${lab} md:col-span-2`}>{l('subitems')}<textarea className={input} rows={3} value={f.subitems} onChange={e => set('subitems', e.target.value)} /></label>
        <label className={lab}>{l('respType')}
          <select className={input} value={f.resp_type} onChange={e => { set('resp_type', e.target.value); set('resp_ref', '') }}>
            {['position', 'head', 'mentor', 'candidate', 'member', 'none'].map(x => <option key={x} value={x}>{l(`r_${x}`)}</option>)}
          </select>
        </label>
        {(f.resp_type === 'position' || f.resp_type === 'head') && (
          <label className={lab}>{l('r_position')}<select className={input} value={f.resp_ref} onChange={e => set('resp_ref', e.target.value)}>
            <option value="" />{positions.map(p => <option key={p.code} value={p.code}>{pname(p)}</option>)}</select></label>
        )}
        {f.resp_type === 'member' && (
          <label className={lab}>{l('r_member')}<select className={input} value={f.resp_ref} onChange={e => set('resp_ref', e.target.value)}>
            <option value="" />{members.map(m => <option key={m.id} value={String(m.id)}>{m.name}</option>)}</select></label>
        )}
        <label className={lab}>{l('timing')}
          <select className={input} value={f.timing} onChange={e => set('timing', e.target.value)}>{['approval', 'before', 'after'].map(x => <option key={x} value={x}>{l(`t_${x}`)}</option>)}</select></label>
        {f.timing !== 'approval' && <label className={lab}>{l('sendDays')}<input type="number" min={0} max={60} className={input} value={f.send_days} onChange={e => set('send_days', e.target.value)} /></label>}
        <label className={lab}>{l('dueDays')}<input type="number" min={0} max={90} className={input} value={f.due_days} onChange={e => set('due_days', e.target.value)} /></label>
        <label className={lab}>{l('input')}
          <select className={input} value={f.input_type} onChange={e => set('input_type', e.target.value)}>
            {['', 'ceremony_day', 'mentor', 'position'].map(x => <option key={x} value={x}>{l(`i_${x || 'none'}`)}</option>)}</select></label>
        {f.input_type === 'position' && (
          <label className={lab}>{l('chooseFn')}<select className={input} value={f.input_default} onChange={e => set('input_default', e.target.value)}>
            <option value="" />{positions.map(p => <option key={p.code} value={p.code}>{pname(p)}</option>)}</select></label>
        )}
        <label className={lab}>{l('auto')}
          <select className={input} value={f.auto_rule} onChange={e => set('auto_rule', e.target.value)}>{['', 'two_guests'].map(x => <option key={x} value={x}>{l(`a_${x || 'none'}`)}</option>)}</select></label>
        <label className={lab}>{l('stageWord')}
          <select className={input} value={f.stage_id} onChange={e => set('stage_id', Number(e.target.value))}>{stages.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label>
        <div className="md:col-span-2">
          <span className={lab}>{l('recipients')}</span>
          <div className="flex flex-wrap gap-3 text-sm">
            {RC.map(k => <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={f.recipients.includes(k)} onChange={() => toggleRc(k)} />{l(`rc_${k}`)}</label>)}
            {extra.map(k => <span key={k} className="text-xs bg-gray-100 rounded px-2 py-0.5">{k} <button onClick={() => toggleRc(k)}>×</button></span>)}
          </div>
        </div>
        <label className={`${lab} md:col-span-2`}>{l('message')}<textarea className={input} rows={6} value={f.message} onChange={e => set('message', e.target.value)} /></label>
      </div>
      {prev && <pre className="mt-2 text-xs bg-gray-50 rounded-lg p-2 whitespace-pre-wrap">{prev}</pre>}
      {err && <p className="text-sm text-red-600 mt-2">{err}</p>}
      {info && <p className="text-sm text-green-700 mt-2">{info}</p>}
      <div className="flex flex-wrap gap-2 mt-4">
        <button className={`${btn} bg-gray-900 text-white`} onClick={save}>{l('save')}</button>
        <button className={`${btn} bg-gray-100`} onClick={preview}>{l('preview')}</button>
        <button className={`${btn} bg-gray-100`} onClick={test}>{l('test')}</button>
        <button className={`${btn} bg-gray-100`} onClick={onClose}>{l('cancel')}</button>
      </div>
    </Modal>
  )
}
