import { renderBulletin } from './bulletin.js';
import {
  confirmConnectingRide, confirmRide, departPlannedRide, departShuttle, prepareDriverHandoff,
  prepareRidePlan, receiveBoardingReceipt, receiveDriverHandoff, stationDepartures, stationRidePlans,
  stopWaitingAndDepart, withdrawConnectingRide,
} from './shuttle-departure-store.js';
import { sameShift } from './shuttle-store.js';
import { SITE_NOTICES, siteNotice } from './site-notice-store.js';
import { currentMeetingPoint, meetingPoints, publishMeetingPoint, SHUTTLE_MEETING_POINTS } from './shuttle-meeting-store.js';
import { driverHandoff, readBoardingReceipt, readDriverReceipt } from './shuttle-driver-handoff.js';
import { downloadJSON } from './json-download.js';
import { downloadMeetingDirections, createMeetingDisplay, readMeetingDisplayEnd,
  registerMeetingDisplayEnd, saveMeetingDisplay } from './shuttle-meeting-display.js';

const site = new URLSearchParams(location.search).get('site')?.trim() ?? '';
const shift = document.querySelector('#departure-shift');
const notice = document.querySelector('#departure-notice');
const form = document.querySelector('#departure-form');
const reservations = document.querySelector('#departure-reservations');
const confirm = document.querySelector('#confirm-departure');
const result = document.querySelector('#departure-result');
const history = document.querySelector('#departure-records');
const prepareForm = document.querySelector('#ride-prepare');
const prepareButton = document.querySelector('#ride-prepare-button');
const vehicle = document.querySelector('#ride-vehicle');
const time = document.querySelector('#ride-time');
const seats = document.querySelector('#ride-seats');
const plans = document.querySelector('#ride-plans');
const rideForm = document.querySelector('#ride-confirm');
const rideReservation = document.querySelector('#ride-reservation');
const rideConfirm = document.querySelector('#ride-confirm-button');
const rideDepart = document.querySelector('#ride-depart');
const rideResult = document.querySelector('#ride-result');
const rideCode = document.querySelector('#ride-code');
const rideStopWaiting = document.querySelector('#ride-stop-waiting');
const connectingForm = document.querySelector('#ride-connecting');
const connectingTarget = document.querySelector('#ride-connecting-plan');
const connectingCode = document.querySelector('#ride-connecting-code');
const connectingButton = document.querySelector('#ride-connecting-button');
const connectingWithdraw = document.querySelector('#ride-connecting-withdraw');
const connectingResult = document.querySelector('#ride-connecting-result');
const driverIssue = document.querySelector('#ride-driver-issue');
const driverFile = document.querySelector('#ride-driver-receipt');
const driverStatus = document.querySelector('#ride-driver-status');
const boardingFile = document.querySelector('#ride-boarding-receipt');
const boardingStatus = document.querySelector('#ride-boarding-status');
const meetingForm = document.querySelector('#shuttle-meeting-form');
const meetingChoice = document.querySelector('#departure-meeting-point');
const meetingButton = document.querySelector('#publish-shuttle-meeting');
const meetingCurrent = document.querySelector('#departure-meeting-current');
const meetingResult = document.querySelector('#departure-meeting-result');
const downloadMeetingDisplay = document.querySelector('#download-meeting-display');
const receiveDisplayEnd = document.querySelector('#receive-meeting-display-end');
const displayEndFile = document.querySelector('#meeting-display-end-file');
const displayEndResult = document.querySelector('#meeting-display-end-result');
meetingChoice.replaceChildren(new Option('请选择', ''), ...Object.entries(meetingPoints).map(([point, label]) => new Option(label, point)));
document.querySelector('#departure-back').href = `./site-shuttle-desk.html?${new URLSearchParams({ site })}`;

let shown;
let saving = false;
let updatingPlan = false;
let preparingMeetingDisplay = false;

function refreshMeeting() {
  const point = currentMeetingPoint(site, shown);
  meetingCurrent.textContent = point ? `本班会合点：${point.label}` : '本班尚未发布会合点。';
  meetingButton.disabled = !shown;
  downloadMeetingDisplay.disabled = preparingMeetingDisplay || !point;
}

function refreshPlans(selected = plans.value) {
  const departures = stationDepartures(site);
  const current = stationRidePlans(site).filter(plan => sameShift(plan.shift, shown));
  plans.replaceChildren(...current.map(plan => {
    const label = departures.some(record => record.planId === plan.id) ? '已发车' : '待发车';
    const handoff = driverHandoff(plan.id);
    const capacity = plan.seats
      ? ` / ${plan.seats} 席 · ${Object.keys(handoff?.boarded ?? {}).length} 项已登车${handoff?.closedAt ? ' · 等待已结束' : ''}`
      : '';
    return new Option(`${plan.vehicle} · ${plan.time} · ${plan.riders.length} 项已确认${capacity} · ${label}`, plan.id);
  }));
  if (current.some(plan => plan.id === selected)) plans.value = selected;
  const plan = current.find(entry => entry.id === plans.value);
  const open = plan && !departures.some(record => record.planId === plan.id);
  const handoff = plan ? driverHandoff(plan.id) : undefined;
  const closed = Boolean(handoff?.closedAt);
  driverIssue.disabled = updatingPlan || !open || !plan.riders.length;
  prepareButton.disabled = updatingPlan || !shown;
  rideConfirm.disabled = updatingPlan || !open;
  rideDepart.disabled = updatingPlan || !open || !plan.riders.length;
  rideStopWaiting.disabled = updatingPlan || !open || !plan?.seats || !handoff
    || !Object.keys(handoff.boarded ?? {}).length || closed;
  const connectingOptions = current.filter(other => other.seats && other.id !== plans.value
    && !departures.some(record => record.planId === other.id)
    && other.riders.length < other.seats);
  const previousConnecting = connectingTarget.value;
  connectingTarget.replaceChildren(new Option('请选择有空位的接续车', ''),
    ...connectingOptions.map(other => new Option(`${other.vehicle} · ${other.time} · 剩 ${other.seats - other.riders.length} 席`, other.id)));
  if (connectingOptions.some(other => other.id === previousConnecting)) connectingTarget.value = previousConnecting;
  connectingButton.disabled = updatingPlan || !plan?.seats || !closed;
  connectingWithdraw.disabled = updatingPlan;
}

function refresh() {
  const active = siteNotice(site);
  if (shown && !sameShift(shown, active) && reservations.value.trim()) {
    reservations.value = '';
    result.textContent = '本站值守已变更，请核对当班指引。';
  }
  if (shown && !sameShift(shown, active)) {
    rideReservation.value = '';
    clearRideResult();
  }
  shown = active;
  shift.textContent = shown ? `${site} · ${shown.version} · 启用时间 ${shown.activatedAt}` : '本站没有现行值守。';
  renderBulletin(notice, shown?.markup ?? '');
  refreshMeeting();
  confirm.disabled = saving || !shown;
  history.replaceChildren(...stationDepartures(site).map(record => {
    const item = document.createElement('li');
    const planned = record.vehicle ? `${record.vehicle} · 计划 ${record.plannedTime} · ` : '';
    const point = record.meetingPoint ? ` · 发车会合点 ${record.meetingPoint.label}` : '';
    item.textContent = `${planned}${record.departedAt} · ${record.version} · ${record.reservations.length} 项已发车 · 车次 ${record.id}${point}`;
    return item;
  }));
  refreshPlans();
}

meetingForm.addEventListener('submit', event => {
  event.preventDefault();
  try {
    const point = publishMeetingPoint(site, shown, meetingChoice.value);
    meetingResult.textContent = `已发布本班会合点：${point.label}。`;
    refreshMeeting();
  } catch (error) {
    meetingResult.textContent = error.message;
  }
});

downloadMeetingDisplay.addEventListener('click', async () => {
  const active = siteNotice(site);
  const meeting = currentMeetingPoint(site, active);
  if (preparingMeetingDisplay || !meeting) return;
  preparingMeetingDisplay = true;
  refreshMeeting();
  try {
    const steps = await downloadMeetingDirections(meeting.point);
    const current = siteNotice(site);
    if (!sameShift(current, active) || currentMeetingPoint(site, current)?.announcedAt !== meeting.announcedAt) {
      throw new Error('会合点在准备材料期间变更，请重新下载。');
    }
    const display = createMeetingDisplay(active, meeting, steps);
    saveMeetingDisplay(display);
    downloadJSON(display, `meeting-display-${display.id}.json`);
    meetingResult.textContent = `已下载 ${meeting.label} 公示屏材料。`;
  } catch (error) {
    meetingResult.textContent = error.message;
  } finally {
    preparingMeetingDisplay = false;
    refreshMeeting();
  }
});

receiveDisplayEnd.addEventListener('submit', async event => {
  event.preventDefault();
  const file = displayEndFile.files[0];
  if (!file) return;
  try {
    const confirmation = readMeetingDisplayEnd(await file.text());
    if (displayEndFile.files[0] !== file) return;
    const closed = registerMeetingDisplayEnd(site, confirmation);
    displayEndResult.textContent = `已登记 ${meetingPoints[closed.point]} 公示撤下 · ${closed.id}。`;
  } catch (error) {
    if (displayEndFile.files[0] === file) displayEndResult.textContent = error.message;
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!shown || saving) return;
  const expectedShift = shown;
  const numbers = reservations.value.toLowerCase().split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  saving = true;
  confirm.disabled = true;
  try {
    await departShuttle(site, expectedShift, numbers);
    result.textContent = '本站本次发车已登记。';
    reservations.value = '';
  } catch (error) {
    result.textContent = error.message;
  } finally {
    saving = false;
    refresh();
  }
});

function clearRideResult() {
  rideResult.textContent = '';
  rideCode.hidden = true;
  rideCode.querySelector('code').textContent = '';
}

async function changeRide(action, completed, output = rideResult) {
  if (!shown || updatingPlan) return;
  const expected = shown;
  const planId = plans.value;
  updatingPlan = true;
  clearRideResult();
  refreshPlans();
  try {
    completed(await action(expected, planId));
  } catch (error) {
    output.textContent = error.message;
  } finally {
    updatingPlan = false;
    refresh();
  }
}

prepareForm.addEventListener('submit', event => {
  event.preventDefault();
  changeRide(expected => prepareRidePlan(site, expected, vehicle.value.trim().toUpperCase(), time.value, seats.value === '' ? undefined : seats.valueAsNumber), plan => {
    refreshPlans(plan.id);
    rideResult.textContent = '已登记预备行程。';
  });
});

plans.addEventListener('change', () => {
  clearRideResult();
  connectingResult.textContent = '';
  refreshPlans();
});

connectingCode.addEventListener('input', () => { connectingResult.textContent = ''; });

rideForm.addEventListener('submit', event => {
  event.preventDefault();
  changeRide((expected, planId) => confirmRide(site, expected, planId, rideReservation.value), rider => {
    rideResult.textContent = '本站搭乘确认已签发。';
    rideCode.querySelector('code').textContent = rider.id;
    rideCode.hidden = false;
  });
});

rideDepart.addEventListener('click', () => {
  changeRide((expected, planId) => departPlannedRide(site, expected, planId), () => {
    rideResult.textContent = '指定车辆本次发车已登记。';
  });
});

rideStopWaiting.addEventListener('click', () => {
  changeRide((expected, planId) => stopWaitingAndDepart(site, expected, planId), outcome => {
    const boarded = outcome.boardedRiders.map(rider => rider.id).join('、') || '无';
    const waiting = outcome.waitingRiders.map(rider => rider.id).join('、') || '无';
    rideResult.textContent = `已结束等待并按实际名单发车。实际登车：${boarded}；继续持原号办理：${waiting}。`;
  });
});

async function changeConnecting(action, completed) {
  if (!shown || updatingPlan) return;
  const expected = shown;
  const targetId = connectingTarget.value;
  updatingPlan = true;
  connectingResult.textContent = '';
  refreshPlans();
  try {
    completed(await action(expected, targetId));
  } catch (error) {
    connectingResult.textContent = error.message;
  } finally {
    updatingPlan = false;
    if (connectingTarget.querySelector(`option[value="${targetId}"]`)) connectingTarget.value = targetId;
    refreshPlans();
  }
}

connectingForm.addEventListener('submit', event => {
  event.preventDefault();
  changeConnecting(
    (expected, targetId) => confirmConnectingRide(site, expected, targetId, connectingCode.value.trim().toLowerCase()),
    rider => {
      connectingResult.textContent = `搭乘号 ${rider.id} 已在接续车办妥，原搭乘号继续有效。`;
    },
  );
});

connectingWithdraw.addEventListener('click', () => {
  changeConnecting(
    (expected, targetId) => withdrawConnectingRide(site, expected, targetId, connectingCode.value.trim().toLowerCase()),
    rider => {
      connectingResult.textContent = `搭乘号 ${rider.id} 的接续办理已撤回，可收回原车迟到的登车回执。`;
    },
  );
});

driverIssue.addEventListener('click', () => {
  changeRide((expected, planId) => prepareDriverHandoff(site, expected, planId), order => {
    downloadJSON(order, `driver-handoff-${order.id}.json`);
    driverStatus.textContent = driverHandoff(order.planId).acknowledgedAt ? '已收回本次司机确认。' : '已发司机交班单，等待本次确认。';
  });
});

document.querySelector('#ride-driver-import').addEventListener('submit', async event => {
  event.preventDefault();
  const file = driverFile.files[0];
  if (!file) return;
  try {
    const receipt = readDriverReceipt(await file.text());
    if (driverFile.files[0] !== file) return;
    await receiveDriverHandoff(site, receipt);
    if (driverFile.files[0] === file) driverStatus.textContent = `已收回 ${receipt.vehicle} 的本次司机确认。`;
  } catch (error) {
    if (driverFile.files[0] === file) driverStatus.textContent = error.message;
  }
});

document.querySelector('#ride-boarding-import').addEventListener('submit', async event => {
  event.preventDefault();
  const file = boardingFile.files[0];
  if (!file) return;
  try {
    const receipt = readBoardingReceipt(await file.text());
    if (boardingFile.files[0] !== file) return;
    await receiveBoardingReceipt(site, receipt);
    if (boardingFile.files[0] === file) boardingStatus.textContent = `已记录 ${receipt.vehicle} 的登车号 ${receipt.boardingId}。`;
    refreshPlans();
  } catch (error) {
    if (boardingFile.files[0] === file) boardingStatus.textContent = error.message;
  }
});

window.addEventListener('storage', event => {
  if (event.key === SITE_NOTICES || event.key?.startsWith('release-verify-desk:shuttle-departures:')) refresh();
  if (event.key === SHUTTLE_MEETING_POINTS) refreshMeeting();
});
refresh();
