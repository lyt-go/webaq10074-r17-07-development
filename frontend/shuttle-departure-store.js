import { readRecords } from './release-evidence.js';
import { findReservation, sameShift } from './shuttle-store.js';
import { siteNotice } from './site-notice-store.js';
import { currentMeetingPoint } from './shuttle-meeting-store.js';
import {
  boardingWindowClosedAt, closeBoardingWindow, collectBoardingReceipt, collectDriverReceipt,
  driverHandoff, issueDriverOrder, requireDriverReceipt,
} from './shuttle-driver-handoff.js';

function departuresKey(site) {
  return `release-verify-desk:shuttle-departures:${encodeURIComponent(site)}`;
}

function plansKey(site) {
  return `${departuresKey(site)}:plans`;
}

export function stationRidePlans(site) {
  return Object.values(readRecords(plansKey(site)));
}

function withStationLock(site, action) {
  return navigator.locks ? navigator.locks.request(departuresKey(site), action) : action();
}

function currentShift(site, expectedShift) {
  const current = siteNotice(site);
  if (!sameShift(current, expectedShift)) throw new Error('本站值守已变更，请核对当班指引。');
  return current;
}

function storeDeparture(site, current, reservations, plan) {
  const key = departuresKey(site);
  const records = readRecords(key);
  const alreadyDeparted = new Set(Object.values(records).flatMap(record => record.reservations));
  if (reservations.some(id => alreadyDeparted.has(id))) throw new Error('此预约已经随车发出。');
  const id = crypto.randomUUID();
  const record = { id, site, version: current.version, activatedAt: current.activatedAt,
    departedAt: new Date().toISOString(), reservations };
  const point = currentMeetingPoint(site, current);
  if (point) record.meetingPoint = point;
  if (plan) {
    record.planId = plan.id;
    record.vehicle = plan.vehicle;
    record.plannedTime = plan.time;
  }
  localStorage.setItem(key, JSON.stringify({ ...records, [id]: record }));
  return record;
}

function appendReservationToDeparture(site, departureId, reservationId) {
  const key = departuresKey(site);
  const records = readRecords(key);
  const record = records[departureId];
  if (!record || record.reservations.includes(reservationId)) return record;
  record.reservations = [...record.reservations, reservationId];
  localStorage.setItem(key, JSON.stringify({ ...records, [departureId]: record }));
  return record;
}

export function stationDepartures(site) {
  return Object.values(readRecords(departuresKey(site))).sort((first, second) =>
    second.departedAt.localeCompare(first.departedAt));
}

export function departShuttle(site, expectedShift, reservationNumbers) {
  const depart = () => {
    const current = currentShift(site, expectedShift);
    const numbers = [...new Set(reservationNumbers)];
    if (!numbers.length) throw new Error('请输入已兑现的本站预约号。');
    const reservations = numbers.map(number => findReservation(site, number));
    if (reservations.some(record => record?.status !== 'fulfilled' || !sameShift(record.shift, current))) {
      throw new Error('名单含非本站、本班或尚未兑现的预约。');
    }
    const ids = reservations.map(record => record.id);
    if (stationRidePlans(site).some(plan => plan.riders.some(rider => ids.includes(rider.reservationId)))) {
      throw new Error('此预约已有指定车辆，请按预备行程发车。');
    }
    return storeDeparture(site, current, ids);
  };
  return withStationLock(site, depart);
}

export function prepareRidePlan(site, expectedShift, vehicle, time, seats) {
  if (!/^CAR-[0-9]{1,6}$/.test(vehicle) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error('请输入车务代号（例如 CAR-01）和计划出发时间。');
  }
  if (seats !== undefined && (!Number.isInteger(seats) || seats < 1 || seats > 80)) {
    throw new Error('逐人验登车次需登记 1 至 80 个座位。');
  }
  return withStationLock(site, () => {
    const { markup, ...shift } = currentShift(site, expectedShift);
    const key = plansKey(site);
    const plans = readRecords(key);
    if (Object.values(plans).some(plan => sameShift(plan.shift, shift) && plan.vehicle === vehicle && plan.time === time)) {
      throw new Error('当班已有该车辆和时段的预备行程。');
    }
    const id = crypto.randomUUID();
    const plan = { id, shift, vehicle, time, riders: [] };
    if (seats !== undefined) plan.seats = seats;
    localStorage.setItem(key, JSON.stringify({ ...plans, [id]: plan }));
    return plan;
  });
}

export function confirmRide(site, expectedShift, planId, reservationId) {
  return withStationLock(site, () => {
    const current = currentShift(site, expectedShift);
    const key = plansKey(site);
    const plans = readRecords(key);
    const plan = plans[planId];
    const departures = stationDepartures(site);
    if (!plan || !sameShift(plan.shift, current) || departures.some(record => record.planId === plan.id)) {
      throw new Error('此预备行程已经发车或不属于现行班次。');
    }
    const reservation = findReservation(site, reservationId);
    if (!reservation?.checkedInAt || reservation.status !== 'fulfilled' || !sameShift(reservation.shift, current)) {
      throw new Error('请先核对本站当班的报到和兑现记录。');
    }
    if (departures.some(record => record.reservations.includes(reservation.id))) {
      throw new Error('此预约已经随车发出。');
    }
    const existing = plan.riders.find(rider => rider.reservationId === reservation.id);
    if (existing) return existing;
    if (boardingWindowClosedAt(plan.id)) throw new Error('原车本次登车等待已结束，请按接续车办理。');
    if (driverHandoff(plan.id)) throw new Error('已发司机交班单，请核对本次名单。');
    if (Object.values(plans).some(other => other.riders.some(rider => rider.reservationId === reservation.id))) {
      throw new Error('此预约已有其他预备行程的搭乘确认。');
    }
    if (plan.seats && plan.riders.length >= plan.seats) throw new Error('该车辆座位已满。');
    const rider = { id: crypto.randomUUID(), reservationId: reservation.id, confirmedAt: new Date().toISOString() };
    plan.riders.push(rider);
    localStorage.setItem(key, JSON.stringify(plans));
    return rider;
  });
}

export function departPlannedRide(site, expectedShift, planId) {
  return withStationLock(site, () => {
    const current = currentShift(site, expectedShift);
    const plan = readRecords(plansKey(site))[planId];
    if (!plan || !sameShift(plan.shift, current) || !plan.riders.length) {
      throw new Error('请选择已有搭乘确认的当班行程。');
    }
    const previous = stationDepartures(site).find(record => record.planId === planId);
    if (previous) return previous;
    requireDriverReceipt(plan);
    return storeDeparture(site, current, plan.riders.map(rider => rider.reservationId), plan);
  });
}

export function stopWaitingAndDepart(site, expectedShift, planId, now = new Date().toISOString()) {
  return withStationLock(site, () => {
    const current = currentShift(site, expectedShift);
    const plan = readRecords(plansKey(site))[planId];
    if (!plan || !sameShift(plan.shift, current) || !plan.seats) {
      throw new Error('请选择本站待发的逐人验登行程。');
    }
    const previous = stationDepartures(site).find(record => record.planId === planId);
    if (previous) return previous;
    const handoff = driverHandoff(plan.id);
    if (!handoff) throw new Error('请先发司机交班单并收回司机确认。');
    const boardedIds = Object.keys(handoff.boarded ?? {});
    if (!boardedIds.length) {
      throw new Error('尚无实际登车回执，请先收回至少一名乘客的登车回执。');
    }
    const closedAt = closeBoardingWindow(plan.id, now).closedAt;
    const riders = plan.riders.filter(rider => handoff.boarded?.[rider.id]);
    const record = storeDeparture(site, current, riders.map(rider => rider.reservationId), plan);
    return { record, closedAt, boardedRiders: riders, waitingRiders: plan.riders.filter(rider => !handoff.boarded?.[rider.id]) };
  });
}

export function confirmConnectingRide(site, expectedShift, targetPlanId, confirmationId) {
  return withStationLock(site, () => {
    const current = currentShift(site, expectedShift);
    const plans = readRecords(plansKey(site));
    const target = plans[targetPlanId];
    if (!target || !sameShift(target.shift, current) || !target.seats) {
      throw new Error('请选择本站当班且确有空位的逐人验登接续车。');
    }
    const departures = stationDepartures(site);
    if (departures.some(record => record.planId === target.id)) {
      throw new Error('接续车已经发车。');
    }
    let source;
    let rider;
    for (const plan of stationRidePlans(site)) {
      const found = plan.riders.find(entry => entry.id === confirmationId);
      if (found) {
        source = plan;
        rider = found;
        break;
      }
    }
    if (!rider) throw new Error('本站没有这份搭乘确认。');
    if (source.id === target.id) throw new Error('接续车不能选择搭乘确认的原车。');
    const handoff = driverHandoff(source.id);
    if (!handoff?.closedAt) {
      throw new Error('原车仍可登车，不能提前交给接续车办理。');
    }
    if (handoff.boarded?.[rider.id]) {
      throw new Error('这位乘客已在原车实际登车，不能安排到接续车。');
    }
    const sourceDeparture = departures.find(record => record.planId === source.id);
    if (sourceDeparture?.reservations.includes(rider.reservationId)) {
      throw new Error('这位乘客已随原车实际发车，不能安排到接续车。');
    }
    if (target.riders.some(entry => entry.reservationId === rider.reservationId)) {
      throw new Error('这位乘客已有接续车的搭乘确认。');
    }
    if (target.riders.length >= target.seats) throw new Error('接续车座位已满。');
    const moved = { id: rider.id, reservationId: rider.reservationId, confirmedAt: rider.confirmedAt,
      movedFromPlanId: source.id, movedAt: new Date().toISOString() };
    target.riders.push(moved);
    localStorage.setItem(plansKey(site), JSON.stringify(plans));
    return moved;
  });
}

export function withdrawConnectingRide(site, expectedShift, targetPlanId, confirmationId) {
  return withStationLock(site, () => {
    const current = currentShift(site, expectedShift);
    const plans = readRecords(plansKey(site));
    const target = plans[targetPlanId];
    if (!target || !sameShift(target.shift, current)) {
      throw new Error('请选择本站当班的接续车行程。');
    }
    if (stationDepartures(site).some(record => record.planId === target.id)) {
      throw new Error('接续车已经发车，不能撤回接续办理。');
    }
    const index = target.riders.findIndex(entry => entry.id === confirmationId && entry.movedFromPlanId);
    if (index < 0) throw new Error('这份搭乘号没有在所选接续车的接续名单内。');
    const [rider] = target.riders.splice(index, 1);
    localStorage.setItem(plansKey(site), JSON.stringify(plans));
    return rider;
  });
}

export function prepareDriverHandoff(site, expectedShift, planId) {
  return withStationLock(site, () => {
    const shift = currentShift(site, expectedShift);
    const plan = readRecords(plansKey(site))[planId];
    if (!plan || !sameShift(plan.shift, shift) || stationDepartures(site).some(record => record.planId === planId)) {
      throw new Error('请选择本站待发的当班行程。');
    }
    return issueDriverOrder(plan, currentMeetingPoint(site, shift)?.point);
  });
}

export function receiveDriverHandoff(site, receipt) {
  if (receipt.site !== site) throw new Error('请选择本站车辆的确认文件。');
  return withStationLock(site, () => collectDriverReceipt(receipt));
}

export function receiveBoardingReceipt(site, receipt) {
  if (receipt.site !== site) throw new Error('请选择本站车辆的登车回执。');
  return withStationLock(site, () => {
    const plan = readRecords(plansKey(site))[receipt.planId];
    const rider = plan?.riders.find(entry => entry.id === receipt.boardingId);
    const diverted = rider && stationRidePlans(site).some(other => other.id !== receipt.planId
      && other.riders.some(entry => entry.id === receipt.boardingId && entry.movedFromPlanId === receipt.planId));
    if (diverted) {
      throw new Error('这位旅客实际已在原车登车，只凭回执迟到不能安排到接续车；请撤回接续办理并按原车核销。');
    }
    const updated = collectBoardingReceipt(receipt);
    const departure = rider
      ? stationDepartures(site).find(record => record.planId === receipt.planId)
      : undefined;
    if (rider && departure && !departure.reservations.includes(rider.reservationId)) {
      const otherDeparture = stationDepartures(site)
        .find(record => record.id !== departure.id && record.reservations.includes(rider.reservationId));
      if (otherDeparture) {
        throw new Error('这位乘客已在接续车办理，迟到的原车登车回执不能再改变实际发车。');
      }
      appendReservationToDeparture(site, departure.id, rider.reservationId);
    }
    return updated;
  });
}

export function findRideConfirmation(site, confirmationId) {
  const matches = [];
  for (const plan of stationRidePlans(site)) {
    const rider = plan.riders.find(entry => entry.id === confirmationId);
    if (rider) matches.push({ plan, rider });
  }
  const current = matches.find(entry => entry.rider.movedFromPlanId) ?? matches[0];
  if (!current) return undefined;
  const { plan, rider } = current;
  const planDeparture = stationDepartures(site).find(record => record.planId === plan.id);
  const departure = planDeparture?.reservations.includes(rider.reservationId) ? planDeparture : undefined;
  const handoff = driverHandoff(plan.id);
  const boardedAt = plan.seats ? handoff?.boarded?.[rider.id] : undefined;
  const closedAt = handoff?.closedAt;
  return { plan, rider, departure, boardedAt, closedAt, movedFromPlanId: rider.movedFromPlanId };
}
