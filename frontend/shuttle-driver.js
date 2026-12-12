import {
  acceptDriverOrder, boardingWindowClosedAt, createBoardingReceipt, readDriverOrder,
} from './shuttle-driver-handoff.js';
import { downloadJSON } from './json-download.js';
import { meetingPoints } from './shuttle-meeting-store.js';

const input = document.querySelector('#driver-order');
const vehicle = document.querySelector('#driver-vehicle');
const result = document.querySelector('#driver-result');
const riders = document.querySelector('#driver-riders');
const boarding = document.querySelector('#driver-board');
const boardingCode = document.querySelector('#driver-boarding-code');
const delayInput = document.querySelector('#driver-delay');
const acceptForm = document.querySelector('#driver-accept');
const boardForm = document.querySelector('#driver-board');
const acceptButton = acceptForm.querySelector('button');
const boardButton = boardForm.querySelector('button');
const handoffState = document.querySelector('#driver-handoff-state');

function simulatedDelayMs() {
  const fromQuery = Number(new URLSearchParams(location.search).get('delay'));
  if (Number.isFinite(fromQuery) && fromQuery > 0) return Math.min(fromQuery, 10000);
  const fromInput = Number(delayInput.value);
  if (Number.isFinite(fromInput) && fromInput > 0) return Math.min(fromInput, 10000);
  return 0;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

let pending = false;

function setPending(message) {
  pending = true;
  acceptButton.disabled = true;
  boardButton.disabled = true;
  result.textContent = message;
}

function clearPending() {
  pending = false;
  acceptButton.disabled = false;
  boardButton.disabled = boarding.hidden;
}

input.addEventListener('change', () => {
  result.textContent = '';
  handoffState.textContent = '';
  riders.replaceChildren();
  boarding.hidden = true;
  boardButton.disabled = true;
});

acceptForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (pending) return;
  const file = input.files[0];
  if (!file) return;
  setPending('交班确认请求已进入办理，等待页面恢复。');
  try {
    await wait(simulatedDelayMs());
    const order = readDriverOrder(await file.text());
    if (input.files[0] !== file) return;
    const receipt = acceptDriverOrder(order, vehicle.value);
    riders.replaceChildren(...receipt.riders.map(code => {
      const row = document.createElement('li');
      row.textContent = code;
      return row;
    }));
    if (order.seats) {
      boardingCode.replaceChildren(...order.riders.map(code => new Option(code, code)));
      boarding.hidden = false;
      boardButton.disabled = false;
      const closedAt = boardingWindowClosedAt(order.planId);
      handoffState.textContent = closedAt
        ? `本次原车登车等待已于 ${closedAt} 结束，旧交班单不能再出具具有发车效力的登车回执。`
        : '本次原车仍可登车，可逐人登记实际登车。';
    }
    downloadJSON(receipt, `driver-ack-${order.id}.json`);
    const point = order.meetingPoint ? ` 会合点 ${meetingPoints[order.meetingPoint]}。` : '';
    result.textContent = `${order.site} ${order.vehicle} 已确认 ${order.riders.length} 项搭乘。${point}`;
  } catch (error) {
    if (input.files[0] === file) result.textContent = error.message;
  } finally {
    clearPending();
  }
});

boardForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (pending) return;
  const file = input.files[0];
  if (!file) return;
  setPending('登车登记请求已进入办理，等待页面恢复。');
  try {
    await wait(simulatedDelayMs());
    const order = readDriverOrder(await file.text());
    if (input.files[0] !== file) return;
    const closedAt = boardingWindowClosedAt(order.planId);
    if (closedAt) {
      handoffState.textContent = `本次原车登车等待已于 ${closedAt} 结束，这位旅客应到接续车办理。`;
      result.textContent = '原车已结束这位的登车机会，不能再下载具有原车发车效力的登车回执。';
      return;
    }
    const receipt = createBoardingReceipt(order, vehicle.value, boardingCode.value);
    downloadJSON(receipt, `shuttle-boarding-${order.id}-${receipt.boardingId}.json`);
    result.textContent = `已登记 ${receipt.vehicle} 实际登车号 ${receipt.boardingId}。`;
  } catch (error) {
    if (input.files[0] === file) result.textContent = error.message;
  } finally {
    clearPending();
  }
});
