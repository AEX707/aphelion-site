// Cancellation policies — one per listing (tours.cancellation_policy).
// Used by tour.html (page + badge), partner-dashboard.html (picker) and admin.html (emails).
// The booking keeps the policy it was made under (bookings.cancellation_policy, set by a DB trigger),
// so changing a listing's policy only affects new bookings.
// Texts are in English; i18n.js translates them (see the language files).
(function () {
  const P = {
    flexible: {
      card: 'Free cancellation 24h',
      label: 'Flexible',
      badge: 'Free cancellation up to 24 hours before',
      lines: [
        'Full refund if cancelled at least 24 hours before the start',
        'No refund if cancelled less than 24 hours before the start, or no-show'
      ]
    },
    standard: {
      card: 'Free cancellation 72h',
      label: 'Standard',
      badge: 'Free cancellation up to 72 hours before',
      lines: [
        'Full refund if cancelled more than 72 hours before the start',
        '50% refund if cancelled 24–72 hours before the start',
        'No refund if cancelled less than 24 hours before the start, or no-show'
      ]
    },
    strict: {
      card: 'Free cancellation 7 days',
      label: 'Strict',
      badge: 'Free cancellation up to 7 days before',
      lines: [
        'Full refund if cancelled at least 7 days before the start',
        '50% refund if cancelled between 24 hours and 7 days before the start',
        'No refund if cancelled less than 24 hours before the start, or no-show'
      ]
    },
    long_notice: {
      card: 'Free cancellation 15 days',
      label: 'Long notice',
      badge: 'Free cancellation up to 15 days before',
      lines: [
        'Full refund if cancelled at least 15 days before the start',
        '50% refund if cancelled 4–14 days before the start',
        'No refund if cancelled 3 days or less before the start, or no-show'
      ]
    },
    non_refundable: {
      card: 'Non-refundable',
      label: 'Non-refundable',
      badge: 'Non-refundable',
      lines: [
        'Non-refundable: no refund once the booking is confirmed'
      ]
    }
  };
  const ORDER = ['flexible', 'standard', 'strict', 'long_notice', 'non_refundable'];
  function get(key) { return P[key] || P.standard; }
  window.AEX_CANCEL = { policies: P, order: ORDER, get: get };
})();
