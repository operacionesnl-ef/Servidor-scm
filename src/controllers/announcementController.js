'use strict';

const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const ScheduledNotice = require('../models/ScheduledNotice');
const {
  IS_ANNOUNCEMENT, getAnnouncementOverview, getAnnouncementReaders, serializeScheduled,
} = require('../services/announcementOverview');
const { publishAnnouncement, validateAnnouncement, validateSchedule } = require('../services/announcements');
const { publishNotificationChange } = require('../services/notificationEvents');
const { getNextRun } = require('../utils/noticeSchedule');

const notFound = (res) => res.status(404).json({ message: 'No se encontró el aviso.' });

async function getAnnouncements(req, res, next) {
  try {
    return res.json(await getAnnouncementOverview());
  } catch (error) {
    return next(error);
  }
}

async function getReaders(req, res, next) {
  try {
    const readers = mongoose.isValidObjectId(req.params.id) && await getAnnouncementReaders(req.params.id);
    return readers ? res.json({ readers }) : notFound(res);
  } catch (error) {
    return next(error);
  }
}

/** Publica el aviso ahora o, si trae `startAt`, lo deja programado. */
async function publishGlobalNotification(req, res, next) {
  const { error, value } = validateAnnouncement(req.body);
  if (error) return res.status(400).json({ message: error });
  req.auditSubject = value.title;
  try {
    if (req.body.startAt) {
      const schedule = validateSchedule(req.body);
      if (schedule.error) return res.status(400).json({ message: schedule.error });
      const notice = await ScheduledNotice.create({
        ...value, ...schedule.value, createdBy: req.user._id, createdByName: req.user.nombre,
      });
      return res.status(201).json({ scheduled: serializeScheduled(notice) });
    }
    const { notification, push } = await publishAnnouncement(value, req.user);
    return res.status(201).json({
      id: String(notification._id),
      title: notification.title,
      message: notification.message,
      severity: notification.severity,
      audience: notification.audience,
      createdAt: notification.createdAt,
      push,
    });
  } catch (requestError) {
    return next(requestError);
  }
}

/** Deja de mostrarse a todos; se conserva en el historial. */
async function withdrawAnnouncement(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFound(res);
    const now = new Date();
    const notice = await Notification.findOneAndUpdate(
      { _id: req.params.id, ...IS_ANNOUNCEMENT, withdrawnAt: { $exists: false } },
      { $set: { withdrawnAt: now, visibleUntil: now } },
      { new: true, timestamps: false },
    );
    if (!notice) return notFound(res);
    req.auditSubject = notice.title;
    publishNotificationChange();
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
}

async function updateScheduledNotice(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) return notFound(res);
  const content = validateAnnouncement(req.body);
  const schedule = validateSchedule(req.body);
  const error = content.error || schedule.error;
  if (error) return res.status(400).json({ message: error });
  try {
    const notice = await ScheduledNotice.findOneAndUpdate(
      { _id: req.params.id },
      { $set: { ...content.value, ...schedule.value, status: 'active', lastError: '' } },
      { new: true, runValidators: true },
    );
    if (!notice) return notFound(res);
    req.auditSubject = notice.title;
    return res.json({ scheduled: serializeScheduled(notice) });
  } catch (requestError) {
    return next(requestError);
  }
}

/** Pausa o reanuda. Al reanudar no se envía lo que tocaba durante la pausa. */
async function setScheduledNoticeStatus(req, res, next) {
  const { status } = req.body || {};
  if (!['active', 'paused'].includes(status)) return res.status(400).json({ message: 'Indica si el aviso se pausa o se reanuda.' });
  try {
    const notice = mongoose.isValidObjectId(req.params.id) && await ScheduledNotice.findById(req.params.id);
    if (!notice || notice.status === 'finished') return notFound(res);
    if (status === 'active') {
      const nextRunAt = getNextRun(notice, new Date());
      if (!nextRunAt) return res.status(409).json({ message: 'Su fecha ya pasó. Edítalo para elegir otra.' });
      notice.nextRunAt = nextRunAt;
    }
    notice.status = status;
    await notice.save();
    req.auditSubject = notice.title;
    return res.json({ scheduled: serializeScheduled(notice) });
  } catch (error) {
    return next(error);
  }
}

/** Lo que ya se envió se conserva; solo dejan de salir los siguientes. */
async function deleteScheduledNotice(req, res, next) {
  try {
    const notice = mongoose.isValidObjectId(req.params.id) && await ScheduledNotice.findByIdAndDelete(req.params.id);
    if (!notice) return notFound(res);
    req.auditSubject = notice.title;
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  deleteScheduledNotice,
  getAnnouncements,
  getReaders,
  publishGlobalNotification,
  setScheduledNoticeStatus,
  updateScheduledNotice,
  withdrawAnnouncement,
};
