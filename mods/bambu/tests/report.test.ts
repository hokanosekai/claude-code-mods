import { expect, test } from 'claude-code/testing'

import { ERROR_CODES, errorReport, labelOf } from '../hooks/report'

// Every code the Go helper can put in an error or a failed print event (grep of Errf, errf, fail and Err in
// helper/internal and helper/cmd), plus the two the mod makes up itself.
const HELPER_CODES = [
  'action_busy', 'bad_params', 'bad_request', 'busy', 'cancelled', 'expired', 'external_refused', 'file_changed', 'internal',
  'no_data_dir', 'no_export', 'no_pending', 'no_slicer', 'no_studio_dir', 'offline', 'out_of_bounds', 'override_refused',
  'plate_unsliced', 'print_busy', 'printer_busy', 'printer_error', 'printer_refused', 'refused_by_firmware', 'reply_too_large',
  'send_failed', 'send_unknown', 'slicer_failed', 'slicer_refused', 'slicer_timeout', 'source_refused', 'start_gcode_generic', 'state_unknown',
  'unknown_job', 'unknown_method', 'unknown_preset', 'unknown_slice', 'upload_failed',
]
const MOD_CODES = ['helper_gone', 'timeout']

test('every code the helper can emit has a French label', () => {
  for (const c of [...HELPER_CODES, ...MOD_CODES]) {
    expect(labelOf(c), c).not.toBeNull()
    expect(errorReport({ code: c, message: '' }, false), c).not.toContain(`erreur ${c}`)
  }
  expect(ERROR_CODES.length).toBeGreaterThanOrEqual(HELPER_CODES.length)
})

test('the new labels read as asked', () => {
  expect(labelOf('printer_busy')).toBe('imprimante occupée')
  expect(labelOf('unknown_method')).toBe('helper trop ancien pour cette action, mets le mod à jour')
})
