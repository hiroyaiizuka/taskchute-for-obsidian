import {
  ReminderSettingsModal,
  ReminderSettingsModalOptions,
} from '@/features/reminder/modals/ReminderSettingsModal';
import { t } from '@/i18n';

describe('ReminderSettingsModal', () => {
  let mockApp: unknown;
  let options: ReminderSettingsModalOptions;
  let modal: ReminderSettingsModal;
  let onSave: jest.Mock;
  let onClear: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = '';
    mockApp = {};
    onSave = jest.fn();
    onClear = jest.fn();

    options = {
      currentTime: undefined,
      scheduledTime: '10:00',
      defaultMinutesBefore: 5,
      onSave,
      onClear,
    };

    modal = new ReminderSettingsModal(mockApp as any, options);
  });

  afterEach(() => {
    modal.close();
    document.body.innerHTML = '';
  });

  describe('constructor', () => {
    it('should create modal with correct options', () => {
      expect(modal).toBeDefined();
    });
  });

  describe('onOpen', () => {
    it('should title the modal through the standard header', () => {
      modal.onOpen();
      expect(modal.titleEl.textContent).toBe(
        t('reminder.modal.title', 'Reminder settings')
      );
    });

    it('should render inside the standard Obsidian modal shell', () => {
      modal.open();
      // Obsidian owns the frame: the plugin only tags the modal so its width
      // rule can find it, and no longer builds an overlay or a close button.
      expect(document.body.querySelector('.modal-container')).toBe(modal.containerEl);
      expect(modal.modalEl.classList.contains('modal')).toBe(true);
      expect(modal.modalEl.classList.contains('taskchute-reminder-settings-modal')).toBe(true);
      expect(modal.contentEl.querySelector('.modal-close-button')).toBeNull();
      expect(modal.contentEl.querySelector('.modal-button-container')).not.toBeNull();
    });

    it('should render input field for time', () => {
      modal.onOpen();
      const input = modal.contentEl.querySelector('input[type="time"]');
      expect(input).not.toBeNull();
    });

    it('should show calculated default time when no current setting', () => {
      modal.onOpen();
      const input = modal.contentEl.querySelector(
        'input[type="time"]'
      ) as HTMLInputElement;
      // scheduledTime 10:00 - 5 minutes = 09:55
      expect(input?.value).toBe('09:55');
    });

    it('should show current time when reminder is already set', () => {
      options.currentTime = '08:30';
      modal = new ReminderSettingsModal(mockApp as any, options);
      modal.onOpen();
      const input = modal.contentEl.querySelector(
        'input[type="time"]'
      ) as HTMLInputElement;
      expect(input?.value).toBe('08:30');
    });

    it('should render save button', () => {
      modal.onOpen();
      const buttons = modal.contentEl.querySelectorAll('button');
      const saveButton = Array.from(buttons).find(
        (btn) => btn.textContent === '設定' || btn.textContent === 'Save'
      );
      expect(saveButton).toBeDefined();
    });

    it('should render clear button when reminder is set', () => {
      options.currentTime = '09:55';
      modal = new ReminderSettingsModal(mockApp as any, options);
      modal.onOpen();
      const buttons = modal.contentEl.querySelectorAll('button');
      const clearButton = Array.from(buttons).find(
        (btn) => btn.textContent === '解除' || btn.textContent === 'Clear'
      );
      expect(clearButton).toBeDefined();
    });

    it('should not render clear button when no reminder is set', () => {
      options.currentTime = undefined;
      modal = new ReminderSettingsModal(mockApp as any, options);
      modal.onOpen();
      const buttons = modal.contentEl.querySelectorAll('button');
      const clearButton = Array.from(buttons).find(
        (btn) => btn.textContent === '解除' || btn.textContent === 'Clear'
      );
      expect(clearButton).toBeUndefined();
    });

    it('should show scheduled time info when scheduledTime is available', () => {
      modal.onOpen();
      expect(modal.contentEl.textContent).toContain('10:00');
    });
  });

  describe('button interactions', () => {
    it.each(['save', 'clear'])('keeps a pending reminder %s readable and allows closing without cancelling', async action => {
      let finish!: () => void;
      const pending = new Promise<void>(resolve => { finish = resolve; });
      const submit = action === 'save' ? onSave : onClear;
      submit.mockReturnValue(pending);
      modal = new ReminderSettingsModal(modal.app, { ...options, currentTime: '08:30' });
      modal.open();
      const input = modal.contentEl.querySelector('input')!;
      input.value = '12:34';
      const button = modal.contentEl.querySelector<HTMLButtonElement>(action === 'save' ? '.create' : '.danger')!;
      button.click();
      button.click();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(input.readOnly).toBe(true);
      expect(input.value).toBe('12:34');
      expect(modal.contentEl.textContent).toMatch(/saving.*closing.*cancel|保存中.*閉じ.*取り消/i);
      const close = modal.contentEl.querySelector<HTMLButtonElement>('.mod-cancel')!;
      expect(close.textContent).toBe(t('common.close'));
      close.click();
      expect(modal.containerEl.isConnected).toBe(false);
      finish();
      await pending;
      expect(submit).toHaveBeenCalledTimes(1);
    });

    it('does not start a pending reminder clear from a closed dialog', () => {
      modal = new ReminderSettingsModal(modal.app, { ...options, currentTime: '08:30' });
      modal.open();
      const clear = modal.contentEl.querySelector<HTMLButtonElement>('.danger')!;
      modal.close();
      clear.click();
      expect(onClear).not.toHaveBeenCalled();
    });

    it('keeps the time readable if the pending reminder callback rejects', async () => {
      let fail!: (error: Error) => void;
      const pending = new Promise<void>((_, reject) => { fail = reject; });
      onSave.mockReturnValue(pending);
      modal.open();
      const input = modal.contentEl.querySelector('input')!;
      input.value = '12:34';
      modal.contentEl.querySelector<HTMLButtonElement>('.create')!.click();
      expect(modal.contentEl.querySelector('[role="status"]')).not.toBeNull();
      fail(new Error('save failed'));
      await expect(pending).rejects.toThrow('save failed');
      expect(modal.contentEl.querySelector('[role="alert"]')?.textContent).toBeTruthy();
      expect(input.isConnected).toBe(true);
      expect(input.value).toBe('12:34');
      modal.contentEl.querySelector<HTMLButtonElement>('.mod-cancel')!.click();
      expect(modal.containerEl.isConnected).toBe(false);
    });

    it('should call onSave with input value when save button is clicked', () => {
      modal.onOpen();
      const input = modal.contentEl.querySelector(
        'input[type="time"]'
      ) as HTMLInputElement;
      input.value = '08:45';

      const buttons = modal.contentEl.querySelectorAll('button');
      const saveButton = Array.from(buttons).find(
        (btn) => btn.textContent === '設定' || btn.textContent === 'Save'
      );
      saveButton?.click();

      expect(onSave).toHaveBeenCalledWith('08:45');
    });

    it('should close modal when save button is clicked', () => {
      modal.open();
      const buttons = modal.contentEl.querySelectorAll('button');
      const saveButton = Array.from(buttons).find(
        (btn) => btn.textContent === '設定' || btn.textContent === 'Save'
      );
      saveButton?.click();

      expect(document.body.contains(modal.containerEl)).toBe(false);
      expect(modal.contentEl.children.length).toBe(0);
    });

    it('should call onClear when clear button is clicked', () => {
      options.currentTime = '09:55';
      modal = new ReminderSettingsModal(mockApp as any, options);
      modal.onOpen();

      const buttons = modal.contentEl.querySelectorAll('button');
      const clearButton = Array.from(buttons).find(
        (btn) => btn.textContent === '解除' || btn.textContent === 'Clear'
      );
      clearButton?.click();

      expect(onClear).toHaveBeenCalled();
    });

    it('should close modal when clear button is clicked', () => {
      options.currentTime = '09:55';
      modal = new ReminderSettingsModal(mockApp as any, options);
      modal.open();

      const buttons = modal.contentEl.querySelectorAll('button');
      const clearButton = Array.from(buttons).find(
        (btn) => btn.textContent === '解除' || btn.textContent === 'Clear'
      );
      clearButton?.click();

      expect(document.body.contains(modal.containerEl)).toBe(false);
      expect(modal.contentEl.children.length).toBe(0);
    });

    it('should not call onSave with empty input', () => {
      modal.onOpen();
      const input = modal.contentEl.querySelector(
        'input[type="time"]'
      ) as HTMLInputElement;
      input.value = '';

      const buttons = modal.contentEl.querySelectorAll('button');
      const saveButton = Array.from(buttons).find(
        (btn) => btn.textContent === '設定' || btn.textContent === 'Save'
      );
      saveButton?.click();

      expect(onSave).not.toHaveBeenCalled();
    });

    it('should not call onSave with invalid time format', () => {
      modal.onOpen();
      const input = modal.contentEl.querySelector(
        'input[type="time"]'
      ) as HTMLInputElement;
      input.value = 'invalid';

      const buttons = modal.contentEl.querySelectorAll('button');
      const saveButton = Array.from(buttons).find(
        (btn) => btn.textContent === '設定' || btn.textContent === 'Save'
      );
      saveButton?.click();

      expect(onSave).not.toHaveBeenCalled();
    });
  });

  describe('onClose', () => {
    it('should clean up modal content', () => {
      modal.onOpen();
      modal.onClose();
      expect(modal.contentEl.children.length).toBe(0);
    });
  });

  describe('default time calculation', () => {
    it('should calculate default time when no scheduledTime', () => {
      options.scheduledTime = undefined;
      modal = new ReminderSettingsModal(mockApp as any, options);
      modal.onOpen();

      const input = modal.contentEl.querySelector(
        'input[type="time"]'
      ) as HTMLInputElement;
      // Without scheduledTime, should default to current time
      // We can't predict exact value, but it should be a valid time
      expect(input?.value).toMatch(/^\d{2}:\d{2}$/);
    });

    it('should handle hour rollover correctly', () => {
      options.scheduledTime = '00:03';
      options.defaultMinutesBefore = 5;
      modal = new ReminderSettingsModal(mockApp as any, options);
      modal.onOpen();

      const input = modal.contentEl.querySelector(
        'input[type="time"]'
      ) as HTMLInputElement;
      // 00:03 - 5 minutes = 23:58 (previous day)
      expect(input?.value).toBe('23:58');
    });
  });
});
