'use strict';

// Plain-language messages for error codes returned by the services. Maps (not objects) avoid unsafe key lookups.
const ERRORS = new Map([
  ['invalid_amount', 'Please enter a valid amount, for example 150 or 150.50.'],
  ['insufficient_funds', 'Not enough balance for this payment.'],
  ['wallet_suspended', 'Your wallet is suspended. Please contact the bursary.'],
  ['unknown_provider', 'The service you chose was not found.'],
  ['invalid_provider', 'The service you chose was not found.'],
  ['invalid_idempotency_key', 'This form has expired. Please reload the page and try again.'],
  ['idempotency_key_reuse', 'This form was already used with different details. Please reload the page.'],
  ['service_unavailable', 'The service is not available right now. Please try again in a moment.'],
  ['credential_revoked', 'Your digital ID has been revoked. Please contact the ICT office.'],
  ['credential_suspended', 'Your digital ID is suspended. Please contact the ICT office.'],
  ['no_credential', 'That user has no digital ID yet.'],
  ['unknown_location', 'Unknown gate. Choose a gate from the list.'],
  ['invalid_location', 'Unknown gate. Choose a gate from the list.'],
  ['invalid_user', 'Please enter a valid user id.'],
  ['invalid_date', 'Please use the date format YYYY-MM-DD.'],
  ['invalid_request', 'The request was not valid. Please check the details and try again.'],
  ['forbidden', 'You are not allowed to do that.'],
  ['unauthenticated', 'Please sign in again.'],
  ['session_expired', 'Your session has ended. Please sign in again.'],
]);

const DENIALS = new Map([
  ['invalid_token', 'This is not a valid ABU-SSO code.'],
  ['expired', 'This QR code has expired. Ask the student to refresh it.'],
  ['token_already_used', 'This QR code has already been used.'],
  ['credential_revoked', 'This digital ID has been revoked.'],
  ['credential_suspended', 'This digital ID is suspended.'],
  ['credential_unknown', 'This digital ID is not recognised.'],
  ['not_entitled', 'This student is not allowed to enter here.'],
  ['entitlement_expired', "This student's access has ended."],
]);

const errorText = (code) => ERRORS.get(code) || 'Something went wrong. Please try again.';
const denialText = (reason) => DENIALS.get(reason) || 'Access denied.';

/** Turns a service reply into a message. A 5xx or network failure always reads as "not available". */
const errorFromReply = (reply) => errorText(reply.status >= 500 ? 'service_unavailable' : reply.body && reply.body.error);

module.exports = { errorText, denialText, errorFromReply };
