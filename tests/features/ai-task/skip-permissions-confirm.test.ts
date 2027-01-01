import { skipPermissionsConfirmOptions } from '@/features/ai-task/ui/skipPermissionsConfirm'

describe('skipPermissionsConfirmOptions', () => {
  test('builds the shared destructive device-consent options and supports overriding cancelText', () => {
    const defaultOptions = skipPermissionsConfirmOptions({ name: 'Nightly clean-up' })
    expect(defaultOptions).toEqual({
      title: 'Run "Nightly clean-up" with skip permissions?',
      message: 'This task is set to skip permissions: the AI runs anything without asking.',
      description:
        'Allowing it turns skip permissions on for every AI task on this device, including ones that start automatically. It is kept on this device only (not synced); turn it off any time in the AI task settings.',
      confirmText: 'Allow on this device',
      cancelText: 'Run in auto mode this time',
      destructive: true,
    })

    const saveCancelOptions = skipPermissionsConfirmOptions({
      name: 'Nightly clean-up',
      cancelText: 'Cancel',
    })
    expect(saveCancelOptions.cancelText).toBe('Cancel')
    expect(saveCancelOptions.confirmText).toBe('Allow on this device')
  })
})
