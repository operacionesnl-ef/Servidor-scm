function getInspectionVisitEmailKey({ agencyId, period, calendarEventId, startAt, endAt }) {
  return [
    String(agencyId),
    period,
    String(calendarEventId),
    new Date(startAt).getTime(),
    new Date(endAt).getTime(),
  ].join(':');
}

function getInspectionVisitEmailState(job, agencyId) {
  if (!job) {
    return {
      status: 'pending',
      jobId: null,
      canResume: false,
      error: '',
      templateKey: '',
    };
  }

  const result = (job.results || []).find((recipient) => (
    String(recipient.agencyId) === String(agencyId)
  ));
  const canResume = job.status === 'failed' && (job.results || []).some((recipient) => (
    recipient.status === 'pending'
    || recipient.status === 'cancelled'
    || (recipient.status === 'failed' && recipient.retryable)
  ));

  let status = 'unknown';
  if (job.status === 'queued' || job.status === 'processing') status = 'processing';
  else if (result?.status === 'sent') status = 'sent';
  else if (result?.status === 'failed' && result.retryable) status = 'failed';
  else if (canResume) status = 'failed';

  return {
    status,
    jobId: String(job._id || job.id),
    canResume,
    error: result?.error || job.error || '',
    templateKey: job.templateKey || '',
    templateName: job.templateName || '',
    sentAt: result?.sentAt || null,
  };
}

module.exports = {
  getInspectionVisitEmailKey,
  getInspectionVisitEmailState,
};
