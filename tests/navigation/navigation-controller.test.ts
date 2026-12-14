import NavigationController from '@/ui/navigation/NavigationController';
import { t, type ScopedKey, type ScopedTranslator, type Variables } from '@/i18n';

type NavigationViewStub = {
  tv: ScopedTranslator<'taskChuteView'>;
  app: {
    setting: {
      open: jest.Mock<void, []>;
      openTabById: jest.Mock<void, [string]>;
    };
    vault: {
      getMarkdownFiles: jest.Mock<unknown[], []>;
    };
    metadataCache: {
      getFileCache: jest.Mock<unknown, [unknown]>;
    };
    fileManager: {
      processFrontMatter: jest.Mock;
    };
  };
  plugin: {
    manifest: { id: string };
    settings: {
      recipeFeatureEnabled?: boolean;
      goalFeatureEnabled?: boolean;
    };
    app?: unknown;
    pathManager: {
      getTaskFolderPath: () => string;
      getLogDataPath: () => string;
      getReviewDataPath: () => string;
      ensureFolderExists: jest.Mock;
    };
  };
  navigationState: { selectedSection: string | null; isOpen: boolean };
  registerManagedDomEvent: jest.Mock<void, [HTMLElement, string, EventListener]>;
  reloadTasksAndRestore: jest.Mock;
  showRoutineEditModal: jest.Mock;
  getWeekdayNames: () => string[];
  getCurrentDateString: () => string;
  leaf: unknown;
  navigationOverlay?: HTMLElement;
  navigationPanel?: HTMLElement;
  navigationContent?: HTMLElement;
};

describe('NavigationController', () => {
  function attachCreateEl(target: HTMLElement): void {
    target.createEl = (function (this: HTMLElement, tag: string, options: Record<string, unknown> = {}) {
      const el = document.createElement(tag);
      if (options.cls) {
        el.className = options.cls as string;
      }
      if (options.text) {
        el.textContent = options.text as string;
      }
      if (options.attr) {
        Object.entries(options.attr as Record<string, string>).forEach(([key, value]) => {
          el.setAttribute(key, value);
        });
      }
      attachCreateEl(el);
      this.appendChild(el);
      return el;
    }) as unknown as HTMLElement['createEl'];
  }

  function createController(recipeFeatureEnabled = false, goalFeatureEnabled = false) {
    const registerManagedDomEvent: NavigationViewStub['registerManagedDomEvent'] = jest.fn(
      (target, event, handler) => {
        target.addEventListener(event, handler);
      },
    );

    const view: NavigationViewStub = {
      tv: jest.fn((key: ScopedKey<'taskChuteView'>, fallback: string, vars?: Variables) =>
        t(`taskChuteView.${key}`, fallback, vars),
      ),
      app: {
        setting: {
          open: jest.fn(),
          openTabById: jest.fn(),
        },
        vault: {
          getMarkdownFiles: jest.fn(() => []),
        },
        metadataCache: {
          getFileCache: jest.fn<unknown, [unknown]>(() => undefined),
        },
        fileManager: {
          processFrontMatter: jest.fn(async (_file, updater) => {
            updater({});
          }),
        },
      },
      plugin: {
        manifest: { id: 'taskchute-plus' },
        settings: {
          recipeFeatureEnabled,
          goalFeatureEnabled,
        },
        app: undefined,
        pathManager: {
          getTaskFolderPath: () => 'TASKS',
          getLogDataPath: () => 'LOGS',
          getReviewDataPath: () => 'REVIEWS',
          ensureFolderExists: jest.fn(),
        },
      },
      navigationState: { selectedSection: null, isOpen: false },
      registerManagedDomEvent,
      reloadTasksAndRestore: jest.fn(),
      showRoutineEditModal: jest.fn(),
      getWeekdayNames: () => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      getCurrentDateString: () => '2025-10-09',
      leaf: {},
    };

    view.plugin.app = view.app; // align plugin/app linkage for controllers
    const controller = new NavigationController(
      view as unknown as ConstructorParameters<typeof NavigationController>[0],
    );
    return { controller, view, registerManagedDomEvent };
  }

  test('createNavigationUI wires nav items and managed handlers', async () => {
    const { controller, view, registerManagedDomEvent } = createController();
    const container = document.createElement('div');
    attachCreateEl(container);

    const clickSpy = jest.spyOn(controller, 'handleNavigationItemClick').mockResolvedValue();

    controller.createNavigationUI(container);

    expect(view.navigationOverlay).toBeDefined();
    expect(view.navigationPanel).toBeDefined();
    expect(view.navigationContent).toBeDefined();
    const navItems = container.querySelectorAll('.navigation-nav-item');
    expect(navItems).toHaveLength(5);
    expect(registerManagedDomEvent).toHaveBeenCalledTimes(5);
    expect(Array.from(navItems).map((item) => item.getAttribute('data-section'))).toEqual([
      'routine',
      'review',
      'log',
      'projects',
      'settings',
    ]);
    expect(Array.from(container.querySelectorAll('.navigation-nav-label')).map((item) => item.textContent)).toEqual([
      'Routine',
      'Review',
      'Log',
      'Projects',
      'Settings',
    ]);

    navItems[0].dispatchEvent(new Event('click'));
    await Promise.resolve();
    expect(clickSpy).toHaveBeenCalledWith('routine');
  });

  test('createNavigationUI shows recipe item only when recipe feature is enabled', () => {
    const { controller } = createController(true);
    const container = document.createElement('div');
    attachCreateEl(container);

    controller.createNavigationUI(container);

    expect(Array.from(container.querySelectorAll('.navigation-nav-item')).map((item) => item.getAttribute('data-section'))).toEqual([
      'routine',
      'review',
      'log',
      'projects',
      'recipes',
      'settings',
    ]);
    expect(Array.from(container.querySelectorAll('.navigation-nav-label')).map((item) => item.textContent)).toContain('Recipes');
  });

  test('LEV-426 / LEV-507: Goals and the tree sit after Log, before Projects and Recipes, only while goals are on', () => {
    const sections = (goals: boolean) => {
      const { controller } = createController(true, goals);
      const container = document.createElement('div');
      attachCreateEl(container);
      controller.createNavigationUI(container);
      return Array.from(container.querySelectorAll('.navigation-nav-item')).map((item) => item.getAttribute('data-section'));
    };
    expect(sections(true)).toEqual(['routine', 'review', 'log', 'goals', 'tree', 'projects', 'recipes', 'settings']);
    expect(sections(false)).not.toContain('goals');
    expect(sections(false)).not.toContain('tree');
  });

  test('initializeNavigationEventListeners connects overlay handler', () => {
    const { controller, view, registerManagedDomEvent } = createController();
    const overlay = document.createElement('div');
    attachCreateEl(overlay);
    view.navigationOverlay = overlay;

    const closeSpy = jest.spyOn(controller, 'closeNavigation');

    controller.initializeNavigationEventListeners();

    expect(registerManagedDomEvent).toHaveBeenCalledWith(overlay, 'click', expect.any(Function));

    overlay.click();

    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  test('toggleNavigation switches open state and classes', () => {
    const { controller, view } = createController();
    const container = document.createElement('div');
    attachCreateEl(container);
    controller.createNavigationUI(container);

    expect(view.navigationState.isOpen).toBe(false);
    controller.toggleNavigation();
    expect(view.navigationState.isOpen).toBe(true);
    expect(view.navigationPanel?.classList.contains('navigation-panel-hidden')).toBe(false);
    expect(view.navigationOverlay?.classList.contains('navigation-overlay-hidden')).toBe(false);

    controller.toggleNavigation();
    expect(view.navigationState.isOpen).toBe(false);
    expect(view.navigationPanel?.classList.contains('navigation-panel-hidden')).toBe(true);
    expect(view.navigationOverlay?.classList.contains('navigation-overlay-hidden')).toBe(true);
  });

  test('after a menu item closes the panel, one ☰ opens it again', () => {
    const { controller, view } = createController();
    const container = document.createElement('div');
    attachCreateEl(container);
    controller.createNavigationUI(container);

    controller.toggleNavigation();
    // What a menu item (or the overlay) does after it is chosen.
    controller.closeNavigation();
    expect(view.navigationState.isOpen).toBe(false);

    controller.toggleNavigation();
    expect(view.navigationState.isOpen).toBe(true);
    expect(view.navigationPanel?.classList.contains('navigation-panel-hidden')).toBe(false);
  });
});
