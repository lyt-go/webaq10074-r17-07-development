import { readRecords } from './release-evidence.js';
import { meetingPoints } from './shuttle-meeting-store.js';

const HANDOFFS = 'release-verify-desk:driver-handoffs';
const ORDER = 'shuttle-driver-handoff';
const RECEIPT = 'shuttle-driver-receipt';
const BOARDING = 'shuttle-boarding-receipt';
const ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

function date(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function parse(text, type) {
  const item = JSON.parse(text);
  if (item?.type !== type || item.formatVersion !== 1 || !ID.test(item.id)
      || !ID.test(item.planId) || typeof item.site !== 'string' || !item.site.trim()
      || typeof item.vehicle !== 'string' || !/^CAR-[0-9]{1,6}$/.test(item.vehicle)
      || typeof item.plannedTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.plannedTime)
      || !date(item.issuedAt) || !date(item.activatedAt) || !Array.isArray(item.riders)
      || !item.riders.length || item.riders.some(id => !ID.test(id))
      || new Set(item.riders).size !== item.riders.length
      || (item.meetingPoint !== undefined && !Object.hasOwn(meetingPoints, item.meetingPoint))) {
    throw new Error('请选择本站发车台生成的司机交班材料。');
  }
  const { formatVersion, id, planId, site, vehicle, plannedTime, issuedAt, activatedAt, riders, meetingPoint, seats } = item;
  if (seats !== undefined && (!Number.isInteger(seats) || seats < riders.length || seats > 80 || seats < 1)) {
    throw new Error('交班单的车辆座位数无效。');
  }
  const order = { type, formatVersion, id, planId, site, vehicle, plannedTime, issuedAt, activatedAt, riders, meetingPoint };
  return seats === undefined ? order : { ...order, seats };
}

export function readDriverOrder(text) {
  return parse(text, ORDER);
}

export function readDriverReceipt(text) {
  const item = parse(text, RECEIPT);
  const { acknowledgedAt } = JSON.parse(text);
  if (!date(acknowledgedAt)) throw new Error('司机确认材料缺少确认时间。');
  return { ...item, acknowledgedAt };
}

export function acceptDriverOrder(order, vehicle) {
  if (vehicle.trim().toUpperCase() !== order.vehicle) throw new Error('司机登记的车辆与交班单不符。');
  return { ...order, type: RECEIPT, acknowledgedAt: new Date().toISOString() };
}

export function createBoardingReceipt(order, vehicle, boardingId) {
  if (!order.seats || !order.riders.includes(boardingId)) throw new Error('请选择本车名单内的搭乘号。');
  if (boardingWindowClosedAt(order.planId)) {
    throw new Error('原车本次登车等待已结束，旧交班单不能再出具具有发车效力的登车回执。');
  }
  const { acknowledgedAt, ...confirmed } = acceptDriverOrder(order, vehicle);
  return { ...confirmed, type: BOARDING, boardingId, boardedAt: acknowledgedAt };
}

export function readBoardingReceipt(text) {
  const item = parse(text, BOARDING);
  const { boardingId, boardedAt } = JSON.parse(text);
  if (!item.seats || !item.riders.includes(boardingId) || !date(boardedAt)) {
    throw new Error('请选择含实际搭乘号的司机登车回执。');
  }
  return { ...item, boardingId, boardedAt };
}

export function collectBoardingReceipt(receipt) {
  const record = driverHandoff(receipt.planId);
  if (!record) throw new Error('本站没有发出此司机交班单。');
  const { boardingId, boardedAt, ...original } = receipt;
  if (JSON.stringify({ ...original, type: ORDER }) !== JSON.stringify(record.order)) {
    throw new Error('登车回执与本站发出的司机交班单不符。');
  }
  if (record.boarded?.[boardingId]) return record;
  if (record.closedAt && Date.parse(boardedAt) > Date.parse(record.closedAt)) {
    throw new Error('本次登车等待已结束，这份登车回执不再具有原车发车效力。');
  }
  const updated = { ...record, boarded: { ...record.boarded, [boardingId]: boardedAt } };
  save(updated);
  return updated;
}

export function closeBoardingWindow(planId, closedAt) {
  const record = driverHandoff(planId);
  if (!record) throw new Error('请先发司机交班单。');
  if (record.closedAt) return record;
  const updated = { ...record, closedAt };
  save(updated);
  return updated;
}

export function boardingWindowClosedAt(planId) {
  return driverHandoff(planId)?.closedAt;
}

function save(item) {
  const records = readRecords(HANDOFFS);
  localStorage.setItem(HANDOFFS, JSON.stringify({ ...records, [item.order.planId]: item }));
}

export function driverHandoff(planId) {
  return readRecords(HANDOFFS)[planId];
}

export function issueDriverOrder(plan, meetingPoint) {
  const existing = driverHandoff(plan.id);
  if (existing) return existing.order;
  if (!plan.riders.length) throw new Error('取得搭乘确认后才能生成司机交班单。');
  const order = {
    type: ORDER, formatVersion: 1, id: crypto.randomUUID(), planId: plan.id,
    site: plan.shift.site, vehicle: plan.vehicle, plannedTime: plan.time,
    issuedAt: new Date().toISOString(), activatedAt: plan.shift.activatedAt,
    riders: plan.riders.map(rider => rider.id), meetingPoint,
  };
  if (plan.seats) order.seats = plan.seats;
  save({ order });
  return order;
}

export function collectDriverReceipt(receipt) {
  const record = driverHandoff(receipt.planId);
  if (!record) throw new Error('本站没有发出此司机交班单。');
  const { acknowledgedAt, ...rest } = receipt;
  if (JSON.stringify({ ...rest, type: ORDER }) !== JSON.stringify(record.order)) {
    throw new Error('司机确认与本站原交班单的车辆、班次或名单不符。');
  }
  if (record.acknowledgedAt) return record;
  const updated = { ...record, acknowledgedAt };
  save(updated);
  return updated;
}

export function requireDriverReceipt(plan) {
  const record = driverHandoff(plan.id);
  if (plan.seats) {
    if (!record || plan.riders.some(rider => !record.boarded?.[rider.id])) {
      throw new Error('请先收回所选行程每名乘客的实际登车回执。');
    }
    return;
  }
  if (record && !record.acknowledgedAt) throw new Error('请先收回本次司机交班确认。');
}
