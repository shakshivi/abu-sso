'use strict';

/** Shows a timestamp as "YYYY-MM-DD HH:mm" (UTC), or a dash when missing. */
function formatTime(value) {
  const d = new Date(value);
  if (!value || Number.isNaN(d.getTime())) return '-';
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

module.exports = { formatTime, UUID_RE };
