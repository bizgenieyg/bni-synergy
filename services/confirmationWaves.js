'use strict';

// Confirmation waves of ONE group (the group scheduler calls them at the times of the group's schedule, tab "Сообщения").
// The texts come from the templates of the group (buildConfirmation / buildUnconfirmed); a switched-off message is not sent.
// Each wave keeps its own state (group_settings of this group) so "already sent today" never blocks the other one.

function createWaves({ db, whatsapp, buildConfirmation, buildUnconfirmed, isEnabled = () => true, getTodayStr, getNextMeeting, groupId = 1, getNotifyPhone = null }) {
  const CONFIRM_WAVES = {
    1: { label: 'Волна 1', forKey: 'confirmation_round1_for', dateKey: 'confirmation_round1_date' },
    2: { label: 'Волна 2', forKey: 'confirmation_round2_for', dateKey: 'confirmation_round2_date' },
  };

  async function runConfirmationWave(round) {
    const w = CONFIRM_WAVES[round];
    const state = db.getGroupSettings(groupId);
    if (!isEnabled('confirmation')) { console.log(`[Cron] ${w.label}: сообщение выключено в настройках группы, пропускаем`); return; }
    const nextMeeting = getNextMeeting();
    if (!nextMeeting) { console.log(`[Cron] ${w.label}: встреча не задана, пропускаем`); return; }

    const today = getTodayStr();
    if (state[w.dateKey] === today) {
      console.log(`[Cron] ${w.label}: уже отправляли сегодня, пропускаем`);
      return;
    }
    db.setGroupSetting(groupId, w.forKey, nextMeeting);
    db.setGroupSetting(groupId, w.dateKey, today);
    db.setGroupSetting(groupId, 'confirmation_sent_for', nextMeeting); // shown in the admin UI

    const guests = db.db.prepare(
      'SELECT * FROM guests WHERE meetingDate=? AND wa_enabled=1 AND confirmed=0 AND group_id=?'
    ).all(nextMeeting, groupId);
    console.log(`[Cron] группа ${groupId}, ${w.label}: найдено ${guests.length} неподтверждённых гостей на ${nextMeeting}`);

    const results = await whatsapp.sendWithDelay(guests, g => buildConfirmation(g, nextMeeting));
    console.log(`[Cron] группа ${groupId}, ${w.label}: найдено ${guests.length}, отправлено ${results.sent}, ошибок ${results.failed}`);
  }

  async function sendUnconfirmedList(round) {
    const w = CONFIRM_WAVES[round];
    const state = db.getGroupSettings(groupId);
    if (!isEnabled(`unconfirmed_list_${round}`)) { console.log(`[Cron] Список после волны ${round}: сообщение выключено, пропускаем`); return; }
    if (state[w.dateKey] !== getTodayStr()) {
      console.log(`[Cron] Список после волны ${round}: волна сегодня не проходила, пропускаем`);
      return;
    }
    const phone = getNotifyPhone ? getNotifyPhone() : '';
    if (!phone) {
      console.log('[Cron] получатель списка не задан, пропускаем');
      return;
    }
    const nextMeeting = getNextMeeting();
    if (!nextMeeting) return;

    const unconfirmed = db.db.prepare(
      'SELECT name, phone FROM guests WHERE meetingDate=? AND confirmed=0 AND wa_enabled=1 AND group_id=? ORDER BY name ASC'
    ).all(nextMeeting, groupId);
    if (!unconfirmed.length) {
      console.log(`[Cron] Список после волны ${round}: все гости подтвердили участие, не отправляем`);
      return;
    }

    const text = buildUnconfirmed(round, { meetingDate: nextMeeting, guests: unconfirmed });
    if (!text) return;

    try {
      await whatsapp.sendMessage(phone, text);
      console.log(`[Cron] Список после волны ${round}: отправлено ${unconfirmed.length} неподтверждённых на ${phone}`);
    } catch (e) {
      console.error('[Cron] Не удалось отправить список неподтверждённых:', e.message);
    }
  }

  return { CONFIRM_WAVES, runConfirmationWave, sendUnconfirmedList };
}

module.exports = { createWaves };
