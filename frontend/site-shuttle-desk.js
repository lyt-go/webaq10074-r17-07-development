import { checkInReservation, findReservation, issueContinuation, reservationKey, reservationStatuses,
  reserveContinuation, reserveFromGuide, sameShift, settleReservation } from './shuttle-store.js';
import { GUIDE_TOPICS, guideTitle, readGuideSlip } from './reader-guides.js';
import { SITE_NOTICES, siteNotice } from './site-notice-store.js';
import { openAttachment } from './reader-attachment.js';
import { readContinuation } from './shuttle-continuation.js';
import {
  acceptShuttleTransfer, activateTransfer, createShuttleTransfer, findShuttleAcceptance,
  readShuttleTransfer, readTransferAcceptance, releaseTransfer,
} from './shuttle-transfer.js';
import { downloadJSON } from './json-download.js';
import { findRideConfirmation } from './shuttle-departure-store.js';
import { readPrintReturn } from './cabinet-print-guide.js';
import { attachArchiveReceipt, findArchiveReceipt, makeClosureBatch } from './shuttle-station-archive.js';

const site = new URLSearchParams(location.search).get('site')?.trim() ?? '';
const form = document.querySelector('#shuttle-lookup');
const input = document.querySelector('#shuttle-lookup-code');
const details = document.querySelector('#shuttle-lookup-details');
const arrival = document.querySelector('#shuttle-arrival-details');
const checkIn = document.querySelector('#check-in-shuttle');
const fulfill = document.querySelector('#fulfill-shuttle');
const cancel = document.querySelector('#cancel-shuttle');
const result = document.querySelector('#shuttle-desk-result');
const exportTransfer = document.querySelector('#shuttle-transfer-export');
const target = document.querySelector('#shuttle-transfer-target');
const downloadTransfer = document.querySelector('#shuttle-transfer-download');
const exportResult = document.querySelector('#shuttle-transfer-export-result');
const transferFile = document.querySelector('#shuttle-transfer-file');
const transferDetails = document.querySelector('#shuttle-transfer-details');
const receive = document.querySelector('#shuttle-transfer-receive');
const downloadAcceptance = document.querySelector('#shuttle-transfer-confirmation');
const receiveResult = document.querySelector('#shuttle-transfer-receive-result');
const rideLookup = document.querySelector('#ride-lookup');
const rideLookupCode = document.querySelector('#ride-lookup-code');
const rideLookupResult = document.querySelector('#ride-lookup-result');
const guideIntake = document.querySelector('#shuttle-guide-intake');
const guideFile = document.querySelector('#shuttle-guide-file');
const guideResult = document.querySelector('#shuttle-guide-desk-result');
const continuationIssue = document.querySelector('#shuttle-continuation-issue');
const continuationDestination = document.querySelector('#shuttle-continuation-target');
const continuationOpen = document.querySelector('#shuttle-continuation-open');
const continuationDownload = document.querySelector('#shuttle-continuation-download');
const continuationGuide = document.querySelector('#shuttle-continuation-guide');
const continuationIssueResult = document.querySelector('#shuttle-continuation-issue-result');
const continuationIntake = document.querySelector('#shuttle-continuation-intake');
const continuationFile = document.querySelector('#shuttle-continuation-file');
const continuationResult = document.querySelector('#shuttle-continuation-intake-result');

document.querySelector('#shuttle-desk-site').textContent = site || '请从站点接班页选择本站。';
const departureLink = document.querySelector('#shuttle-departure-link');
departureLink.hidden = !site;
departureLink.href = `./site-shuttle-departure.html?${new URLSearchParams({ site })}`;
document.querySelector('#shuttle-guide-desk-link').href = `./reader-guides.html?${new URLSearchParams({site})}`;
document.querySelector('#shuttle-archive-link').href = `./shuttle-station-archive.html?${new URLSearchParams({site})}`;
let selected;
let busy = false;
let incoming;
let acceptance;
let continuationRequest;
let continuationRead;
let continuationWriting = false;

function showContinuationActions() {
  continuationDestination.disabled = continuationWriting;
  continuationOpen.disabled = continuationWriting || Boolean(continuationRequest)
    || selected?.status !== 'fulfilled' || !selected.guide;
  continuationDownload.disabled = continuationWriting || !continuationRead;
}

function clearContinuationGuide() {
  continuationRequest?.abort();
  continuationRequest = undefined;
  continuationRead = undefined;
  continuationGuide.hidden = true;
  continuationGuide.textContent = '';
  continuationIssueResult.textContent = '';
  showContinuationActions();
}

function showReservation(record) {
  const changed = selected?.id !== record?.id;
  selected = record;
  if (changed) clearContinuationGuide();
  else showContinuationActions();
  const open = record?.status === 'reserved';
  checkIn.disabled = busy || !open || Boolean(record.checkedInAt) || !sameShift(siteNotice(site), record.shift);
  fulfill.disabled = busy || !open;
  cancel.disabled = busy || !open;
  downloadTransfer.disabled = busy || !open;
  const archive = record ? findArchiveReceipt(site, record.id) : undefined;
  document.querySelector('#shuttle-archive-history').textContent = archive
    ? `已关联站档 · 批件 ${archive.batchId} · 归档时间 ${archive.archivedAt}` : '';
  details.textContent = record
    ? `${record.site} · ${record.shift.version} · 原值守启用时间 ${record.shift.activatedAt} · ${reservationStatuses[record.status]}`
    : '';
  arrival.textContent = record
    ? [`预约时间 ${record.reservedAt}`, record.checkedInAt ? '现场报到 ' + record.checkedInAt : '尚未报到',
      record.meetingPoint && `预约时会合点 ${record.meetingPoint.label}`,
      record.incomingContinuation && `原程 ${record.incomingContinuation.source} · ${record.incomingContinuation.originalId}`]
      .filter(Boolean).join(' · ')
    : '';
}

input.addEventListener('input', () => {
  result.textContent = '';
  exportResult.textContent = '';
  document.querySelector('#shuttle-archive-continuation-result').textContent = '';
  showReservation(undefined);
});

form.addEventListener('submit', event => {
  event.preventDefault();
  exportResult.textContent = '';
  const record = findReservation(site, input.value);
  showReservation(record);
  result.textContent = record ? '' : '本站没有这份接驳预约。';
});

async function processReservation(action, message) {
  if (busy || !selected) return;
  const id = selected.id;
  busy = true;
  showReservation(selected);
  try {
    const record = await action(site, id);
    if (selected?.id === id) {
      showReservation(record);
      result.textContent = message(record);
    }
  } catch (error) {
    if (selected?.id === id) result.textContent = error.message;
  } finally {
    busy = false;
    showReservation(selected);
  }
}

function settle(status) {
  return processReservation((station, id) => settleReservation(station, id, status),
    record => `本站接驳预约${reservationStatuses[record.status]}。`);
}

checkIn.addEventListener('click', () => processReservation(checkInReservation, () => '本站现场报到已登记。'));
fulfill.addEventListener('click', () => settle('fulfilled'));
cancel.addEventListener('click', () => settle('cancelled'));

guideIntake.addEventListener('submit', async event => {
  event.preventDefault();
  const file = guideFile.files[0];
  if (!site || !file) return;
  try {
    const text = await file.text();
    if (guideFile.files[0] !== file) return;
    const record = await reserveFromGuide(site, readGuideSlip(text, site));
    if (guideFile.files[0] !== file) return;
    input.value = record.id;
    showReservation(record);
    guideResult.textContent = `${guideTitle(record.guide)} · 已登记本站预约 ${record.id}。`;
  } catch (error) {
    if (guideFile.files[0] === file) guideResult.textContent = error.message;
  }
});

const paperInput = document.querySelector('#shuttle-cabinet-paper-file');
const paperResult = document.querySelector('#shuttle-cabinet-paper-result');
document.querySelector('#shuttle-cabinet-paper-intake').addEventListener('submit', async event => {
  event.preventDefault();
  const file = paperInput.files[0];
  if (!file || !site) return;
  paperResult.textContent = '正在核对柜内纸面领用。';
  try {
    if (file.size > 4096) throw new Error('请选择本站的柜内纸面领用回条。');
    const slip = await readPrintReturn(await file.text(), site, siteNotice(site));
    if (paperInput.files[0] !== file) return;
    const record = await reserveFromGuide(site, slip);
    if (paperInput.files[0] !== file) return;
    input.value = record.id;
    showReservation(record);
    paperResult.textContent = `已凭纸面回条登记本站预约 ${record.id}。`;
  } catch (error) {
    if (paperInput.files[0] === file) paperResult.textContent = error.message;
  }
});

const archiveIds = document.querySelector('#shuttle-archive-ids');
const archiveExportResult = document.querySelector('#shuttle-archive-export-result');
document.querySelector('#shuttle-archive-export').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const batch = makeClosureBatch(site, archiveIds.value.split(/\r?\n/));
    downloadJSON(batch, `station-closure-${batch.batchId}.json`);
    archiveExportResult.textContent = `已下载 ${batch.records.length} 笔本站结案记录。`;
  } catch (error) {
    archiveExportResult.textContent = error.message;
  }
});

const archiveFile = document.querySelector('#shuttle-archive-file');
const archiveReceiveResult = document.querySelector('#shuttle-archive-receive-result');
document.querySelector('#shuttle-archive-receive').addEventListener('submit', async event => {
  event.preventDefault();
  const file = archiveFile.files[0];
  const button = event.currentTarget.querySelector('button');
  if (!site || !file || button.disabled) return;
  button.disabled = true;
  try {
    const receipt = await attachArchiveReceipt(file, site);
    if (archiveFile.files[0] !== file) return;
    input.value = receipt.record.id;
    showReservation(findReservation(site, receipt.record.id));
    archiveReceiveResult.textContent = `原预约 ${receipt.record.id} 已关联站档回执。`;
  } catch (error) {
    if (archiveFile.files[0] === file) archiveReceiveResult.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

const archiveTarget = document.querySelector('#shuttle-archive-target');
const archiveContinuationResult = document.querySelector('#shuttle-archive-continuation-result');
document.querySelector('#shuttle-archive-continuation').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  if (!selected || button.disabled) return;
  const id = selected.id;
  const destination = archiveTarget.value.trim();
  if (!findArchiveReceipt(site, id)) {
    archiveContinuationResult.textContent = '请先核对并关联这笔预约的站档回执。';
    return;
  }
  button.disabled = true;
  try {
    const ticket = await issueContinuation(site, id, destination);
    if (selected?.id === id) {
      downloadJSON(ticket, `shuttle-continuation-${ticket.id}.json`);
      archiveContinuationResult.textContent = `已凭站档回执为${ticket.destination}下载接续凭据。`;
    }
  } catch (error) {
    if (selected?.id === id) archiveContinuationResult.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

continuationDestination.addEventListener('input', clearContinuationGuide);

continuationIssue.addEventListener('submit', async event => {
  event.preventDefault();
  if (continuationOpen.disabled) return;
  clearContinuationGuide();
  const record = selected;
  const destination = continuationDestination.value.trim();
  const request = new AbortController();
  continuationRequest = request;
  showContinuationActions();
  continuationIssueResult.textContent = '正在打开接续说明。';
  try {
    const resource = await openAttachment(record.guide.topic, request.signal);
    if (request.signal.aborted) return;
    continuationRead = { id: record.id, destination };
    continuationGuide.textContent = resource.text;
    continuationGuide.hidden = false;
    continuationIssueResult.textContent = '已读到接续说明，可下载接续凭据。';
  } catch (error) {
    if (!request.signal.aborted) continuationIssueResult.textContent = error.message;
  } finally {
    if (continuationRequest === request) {
      continuationRequest = undefined;
      showContinuationActions();
    }
  }
});

continuationDownload.addEventListener('click', async () => {
  const confirmed = continuationRead;
  if (!confirmed || continuationWriting) return;
  continuationWriting = true;
  showContinuationActions();
  try {
    const ticket = await issueContinuation(site, confirmed.id, confirmed.destination);
    downloadJSON(ticket, `shuttle-continuation-${ticket.id}.json`);
    if (selected?.id === confirmed.id) {
      continuationIssueResult.textContent = `已为${ticket.destination}下载接续凭据。`;
    }
  } catch (error) {
    if (selected?.id === confirmed.id) continuationIssueResult.textContent = error.message;
  } finally {
    continuationWriting = false;
    showContinuationActions();
  }
});

continuationIntake.addEventListener('submit', async event => {
  event.preventDefault();
  const file = continuationFile.files[0];
  if (!site || !file) return;
  try {
    const text = await file.text();
    if (continuationFile.files[0] !== file) return;
    const ticket = readContinuation(text, GUIDE_TOPICS);
    const record = await reserveContinuation(site, ticket);
    if (continuationFile.files[0] !== file) return;
    input.value = record.id;
    showReservation(record);
    continuationResult.textContent = `已登记本站接续预约 ${record.id}。`;
  } catch (error) {
    if (continuationFile.files[0] === file) continuationResult.textContent = error.message;
  }
});

exportTransfer.addEventListener('submit', event => {
  event.preventDefault();
  if (!selected || busy) return;
  try {
    const transfer = createShuttleTransfer(site, selected.id, target.value.trim());
    downloadJSON(transfer, `shuttle-transfer-${transfer.id}.json`);
    exportResult.textContent = `已准备给${transfer.destination}的转办材料，受理截止 ${transfer.expiresAt}。`;
  } catch (error) {
    exportResult.textContent = error.message;
  }
});

function showIncoming(transfer) {
  incoming = transfer;
  acceptance = transfer && findShuttleAcceptance(site, transfer);
  receive.disabled = !transfer || Boolean(acceptance);
  downloadAcceptance.disabled = !acceptance;
  transferDetails.textContent = transfer
    ? `原站 ${transfer.source} · 原预约号 ${transfer.reservationId} · 原班次 ${transfer.originalShift.version} · 原值守启用时间 ${transfer.originalShift.activatedAt} · 受理截止 ${transfer.expiresAt}`
    : '';
}

transferFile.addEventListener('change', async () => {
  const file = transferFile.files[0];
  showIncoming(undefined);
  receiveResult.textContent = '';
  if (!file) return;
  try {
    const transfer = readShuttleTransfer(await file.text());
    if (transferFile.files[0] !== file) return;
    if (transfer.destination !== site) throw new Error('转办材料的接件站点不是本站。');
    showIncoming(transfer);
    if (acceptance) receiveResult.textContent = '已找到本站接件记录。';
  } catch (error) {
    if (transferFile.files[0] === file) receiveResult.textContent = error.message;
  }
});

receive.addEventListener('click', async () => {
  const transfer = incoming;
  if (!transfer) return;
  receive.disabled = true;
  try {
    await acceptShuttleTransfer(site, transfer);
    if (incoming !== transfer) return;
    showIncoming(transfer);
    receiveResult.textContent = '本站已接件，可下载确认。';
  } catch (error) {
    if (incoming !== transfer) return;
    showIncoming(transfer);
    receiveResult.textContent = error.message;
  }
});

downloadAcceptance.addEventListener('click', () => {
  if (acceptance) downloadJSON(acceptance, `shuttle-acceptance-${acceptance.transferId}.json`);
});

function completeTransfer(selector, action) {
  const form = document.querySelector(selector);
  const input = form.querySelector('input');
  const button = form.querySelector('button');
  const status = document.querySelector('#shuttle-transfer-completion-result');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const file = input.files[0];
    if (!file || button.disabled) return;
    button.disabled = true;
    try {
      const text = await file.text();
      if (input.files[0] !== file) return;
      status.textContent = await action(text);
      if (selected) showReservation(findReservation(site, selected.id));
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

completeTransfer('#shuttle-transfer-release', async text => {
  const transfer = await releaseTransfer(site, readTransferAcceptance(text));
  downloadJSON(transfer, `shuttle-grant-${transfer.transferId}.json`);
  return `已将预约 ${transfer.reservationId} 转出给 ${transfer.site}。`;
});
completeTransfer('#shuttle-transfer-activate', async text => {
  const reservation = await activateTransfer(site, text);
  return `本站可按原预约号 ${reservation.id} 办理报到和兑现。`;
});

rideLookupCode.addEventListener('input', () => { rideLookupResult.textContent = ''; });
rideLookup.addEventListener('submit', event => {
  event.preventDefault();
  const match = findRideConfirmation(site, rideLookupCode.value.trim().toLowerCase());
  if (!match) {
    rideLookupResult.textContent = '本站没有这份搭乘确认。';
    return;
  }
  const { plan, rider, departure, boardedAt, closedAt, movedFromPlanId } = match;
  let status;
  if (departure) {
    status = `已从车辆 ${plan.vehicle} 实际发车于 ${departure.departedAt} · 车次 ${departure.id}`;
  } else if (movedFromPlanId) {
    status = `原车已结束等待，已用原号转入接续车 ${plan.vehicle}，等待接续车发车`;
  } else if (closedAt) {
    status = `原车等待已于 ${closedAt} 结束，应到接续车持原号办理`;
  } else if (sameShift(siteNotice(site), plan.shift)) {
    status = '待发车';
  } else {
    status = '原班次已结束';
  }
  const point = departure?.meetingPoint ? ` · 发车会合点 ${departure.meetingPoint.label}` : '';
  const boarding = boardedAt ? ` · 实际登车登记 ${boardedAt}` : '';
  rideLookupResult.textContent = `${site} · 车辆 ${plan.vehicle} · 计划 ${plan.time} · ${status}${point}${boarding}`;
});

window.addEventListener('storage', event => {
  if (selected && (event.key === SITE_NOTICES || event.key?.startsWith(reservationKey(selected.id)))) {
    showReservation(findReservation(site, selected.id));
  }
});
