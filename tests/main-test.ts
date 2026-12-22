import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryVault } from "./helpers";
import type { Item } from "../src/domain";
import { noteContent } from "../src/repository";
import { editorInfoField, Menu, notices, Plugin, TFile } from "./obsidian-mock";
import DaymarkPlugin from "../src/main";
import { CalendarPanel } from "../src/ui";
/** 仅模拟日期，不冻结首扫分批让步 */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 12, 10));
  notices.length = 0;
});
/** 清理模拟窗口状态 */
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});
/** 公开 Obsidian API 的模拟宿主，生命周期仍调用生产入口 */
function pluginFixture(): {
  plugin: DaymarkPlugin;
  mock: Plugin;
  storage: MemoryVault;
  order: string[];
  ready: () => void;
  leaves: any[];
  expand: ReturnType<typeof vi.fn>;
} {
  // 保留模拟 Vault 原文，检查完整读写链与数据边界
  const storage = new MemoryVault();
  storage.files.set(
    "Daylane/Items/事项.md",
    noteContent(
      {
        "daylane-type": "important-event",
        "daylane-date": "2026-10-09",
        "daylane-status": "open",
        "daylane-rollover-count": 0,
      },
      "原始正文",
    ),
  );
  // 记录宿主监听和扫描顺序，复现缓存未就绪风险
  const order: string[] = [];
  // 模拟宿主文件事件订阅，检查卸载后资源清理
  const events = new Map<string, (...args: unknown[]) => void>();
  // 保存当前处理阶段的事实结果，供后续校验与展示
  const leaves: any[] = [];
  // 保存当前处理阶段的事实结果，供后续校验与展示
  const expand = vi.fn();
  // 左侧容器是默认日历的唯一归属
  const leftRoot = { expand };
  // 右侧容器用于模拟旧版本位置及独立番茄钟
  const rightRoot = { expand: vi.fn() };
  // 文件列表所在的左侧主标签组
  const leftTabs = {};
  // 旧实现拆出的左下方标签组
  const lowerTabs = {};
  // 保存当前处理阶段的事实结果，供后续校验与展示
  let ready: () => void = () => undefined;
  // 保存当前处理阶段的事实结果，供后续校验与展示
  const newLeaf = (side = "main"): any => {
    // 保存日历配置或笔记文件路径，模拟标签页的持久视图状态
    let state: Record<string, unknown> = { compact: false, inbox: false };
    // 取得当前工作区目标页签，承载独立视图
    const leaf = {
      type: "",
      parent:
        side === "left" ? leftTabs : side === "left-bottom" ? lowerTabs : {},
      getRoot: () =>
        side.startsWith("left")
          ? leftRoot
          : side === "right"
            ? rightRoot
            : null,
      detach: vi.fn(() => {
        leaves.splice(leaves.indexOf(leaf), 1);
      }),
      view: { getState: () => state },
      // 标签页在笔记视图尚未加载时仍可以返回保存的状态
      getViewState: () => ({ type: leaf.type, state }),
      loadIfDeferred: vi.fn(async () => undefined),
      setViewState: vi.fn(async (next: any) => {
        leaf.type = next.type;
        state = next.state ?? state;
      }),
      // 打开的笔记会成为后续点击可复用的 Markdown 标签页
      openFile: vi.fn(async (file: TFile) => {
        leaf.type = "markdown";
        state = { file: file.path };
      }),
    };
    leaves.push(leaf);
    return leaf;
  };
  // 提供公开 App 接口替身，生产代码不含测试条件
  const app = {
    vault: {
      configDir: ".obsidian",
      getMarkdownFiles: () => {
        order.push("scan");
        return storage.paths().map((path) => new TFile(path));
      },
      getAbstractFileByPath: (path: string) =>
        storage.files.has(path)
          ? new TFile(path)
          : storage.folders.has(path)
            ? { path }
            : null,
      read: (file: TFile) => storage.read(file.path),
      process: (file: TFile, operation: (content: string) => string) =>
        storage.process(file.path, operation),
      on: (event: string, callback: (...args: unknown[]) => void) => {
        order.push(event);
        events.set(event, callback);
        return () => events.delete(event);
      },
      createFolder: (path: string) => storage.ensureFolder(path),
      create: async (path: string, content: string) => {
        await storage.create(path, content);
        return new TFile(path);
      },
      adapter: {
        exists: async (path: string) => storage.exists(path),
        mkdir: (path: string) => storage.ensureFolder(path),
        write: async (path: string, content: string) => {
          storage.backups.set(path, content);
        },
      },
    },
    fileManager: {
      processFrontMatter: (
        file: TFile,
        callback: (fields: Record<string, unknown>) => void,
      ) => storage.update(file.path, callback),
      trashFile: (file: TFile) => storage.trash(file.path),
      renameFile: (file: TFile, target: string) =>
        storage.rename(file.path, target),
    },
    workspace: {
      getActiveFile: () => new TFile("日志/工作记录.md"),
      // 主窗口悬浮控件挂载到工作区，不创建侧栏叶子
      containerEl: document.body,
      getLeaf: () => newLeaf(),
      getLeftLeaf: vi.fn((split = false) =>
        newLeaf(split ? "left-bottom" : "left"),
      ),
      getRightLeaf: vi.fn(() => newLeaf("right")),
      getLeavesOfType: (type: string) =>
        leaves.filter((leaf) => leaf.type === type),
      revealLeaf: vi.fn(),
      setActiveLeaf: vi.fn(),
      leftSplit: leftRoot,
      rightSplit: rightRoot,
      detachLeavesOfType: vi.fn(),
      onLayoutReady: (callback: () => void) => {
        ready = callback;
      },
    },
  };
  // 加载独立插件入口，验证公开 API 生命周期
  const plugin = new (DaymarkPlugin as unknown as new (
    app: unknown,
  ) => DaymarkPlugin)(app);
  return {
    plugin,
    mock: plugin as unknown as Plugin,
    storage,
    order,
    ready: () => ready(),
    leaves,
    expand,
  };
}
/** 关闭所有注册资源，测试不残留窗口计时器 */
function unload(plugin: DaymarkPlugin, mock: Plugin): void {
  plugin.onunload();
  // 逐项处理当前业务集合，保留每项自己的状态与结果
  for (const dispose of mock.disposers) dispose();
}
/** 常用命令、默认侧栏、设置卡片和右键行为 */
describe("单日插件宿主", () => {
  // 对应模拟仓库中已有的待办笔记
  const item: Item = {
    path: "Daylane/Items/事项.md",
    title: "事项",
    status: "open",
    rolloverCount: 0,
    legacy: false,
  };

  it("按完整路径切换到已打开但尚未加载的待办笔记标签页", async () => {
    // 模拟同名笔记先于待办笔记打开的工作区
    const { plugin, leaves } = pluginFixture();
    await plugin.app.workspace.getLeaf("tab").setViewState({
      type: "markdown",
      state: { file: "其他目录/事项.md" },
    });
    // 后台标签页只通过持久视图状态提供文件路径
    const background = plugin.app.workspace.getLeaf("split");
    await background.setViewState({
      type: "markdown",
      state: { file: item.path },
    });
    leaves[1].view.getState = () => ({});

    await plugin.open(item);

    expect(background.loadIfDeferred).toHaveBeenCalledOnce();
    expect(plugin.app.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(
      background,
      { focus: true },
    );
    expect(plugin.app.workspace.revealLeaf).not.toHaveBeenCalled();
    expect(background.openFile).not.toHaveBeenCalled();
    expect(leaves).toHaveLength(2);
  });

  it("待办笔记已在侧栏打开时展开侧栏并激活原标签页", async () => {
    // 模拟已打开待办笔记但仍折叠的左侧栏
    const { plugin, leaves, expand } = pluginFixture();
    // 左侧栏里的原有笔记标签页
    const sidebarNote = plugin.app.workspace.getLeftLeaf(false)!;
    await sidebarNote.setViewState({
      type: "markdown",
      state: { file: item.path },
    });

    await plugin.open(item);

    expect(expand).toHaveBeenCalledOnce();
    expect(plugin.app.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(
      sidebarNote,
      { focus: true },
    );
    expect(plugin.app.workspace.revealLeaf).not.toHaveBeenCalled();
    expect(leaves).toHaveLength(1);
  });

  it("笔记首次打开时新建标签页，之后再次点击时复用", async () => {
    // 从没有打开待办笔记的工作区开始
    const { plugin, leaves } = pluginFixture();

    await plugin.open(item);

    expect(leaves).toHaveLength(1);
    expect(leaves[0].openFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ path: item.path }),
    );
    expect(plugin.app.workspace.setActiveLeaf).not.toHaveBeenCalled();

    await plugin.open(item);

    expect(leaves).toHaveLength(1);
    expect(leaves[0].openFile).toHaveBeenCalledOnce();
    expect(plugin.app.workspace.setActiveLeaf).toHaveBeenCalledExactlyOnceWith(
      leaves[0],
      { focus: true },
    );
  });

  it("宿主延迟加载样式后按实际尺寸恢复位置，卸载释放尺寸监听", async () => {
    // 模拟 Obsidian 在插件加载完成后才注入主题和插件样式
    let resized = (): void => undefined;
    // 确认卸载会释放浏览器观察器
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        // 保留真实组件注册的尺寸变化回调
        constructor(callback: () => void) {
          resized = callback;
        }
        // 不在测试里依赖浏览器排版引擎
        observe = vi.fn();
        // 由生命周期负责释放监听
        disconnect = disconnect;
      },
    );
    // 保存到右下边缘的位置最容易受加载尺寸变化影响
    const { plugin, mock } = pluginFixture();
    mock.data = { settingsVersion: 2, timerFloatingX: 1, timerFloatingY: 1 };
    try {
      await plugin.onload();
      // 注入样式生效后的实际尺寸并触发浏览器回调
      const floating = document.querySelector(
        ".daylane-floating-timer",
      ) as HTMLElement;
      Object.defineProperty(floating, "offsetWidth", { value: 320 });
      Object.defineProperty(floating, "offsetHeight", { value: 200 });
      resized();
      expect(parseFloat(floating.style.left)).toBe(innerWidth - 328);
      expect(parseFloat(floating.style.top)).toBe(innerHeight - 240);
    } finally {
      unload(plugin, mock);
      vi.unstubAllGlobals();
    }
    expect(disconnect).toHaveBeenCalledOnce();
  });
  it("悬浮条常驻且不创建侧栏，收起后状态栏继续计时并可恢复", async () => {
    // 使用生产加载和持久化链路，检查多个入口共享同一计时
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    // 定位默认出现的迷你条与宿主状态栏入口
    const floating = document.querySelector(
      ".daylane-floating-timer",
    ) as HTMLElement;
    // 状态栏由宿主托管，测试替身不挂载到文档
    const status = (plugin as unknown as { statusEl: HTMLElement }).statusEl;
    expect(floating.hidden).toBe(false);
    expect(plugin.app.workspace.getRightLeaf).not.toHaveBeenCalled();
    (
      floating.querySelector(".daylane-floating-toggle") as HTMLButtonElement
    ).click();
    await vi.waitFor(() =>
      expect(plugin.timer.snapshot().status).toBe("running"),
    );
    vi.setSystemTime(Date.now() + 60_001);
    plugin.timer.tick();
    expect(floating.textContent).toContain("24:00");
    expect(status.textContent).toContain("24:00");
    (
      floating.querySelector(".daylane-floating-minimize") as HTMLButtonElement
    ).click();
    await vi.waitFor(() => expect(floating.hidden).toBe(true));
    expect(mock.data).toMatchObject({ timerFloatingHidden: true });
    vi.setSystemTime(Date.now() + 60_000);
    plugin.timer.tick();
    expect(status.textContent).toContain("23:00");
    (
      status.querySelector(".daylane-status-toggle") as HTMLButtonElement
    ).click();
    await vi.waitFor(() =>
      expect(plugin.timer.snapshot().status).toBe("paused"),
    );
    (
      status.querySelector(".daylane-status-label") as HTMLButtonElement
    ).click();
    await vi.waitFor(() => expect(floating.hidden).toBe(false));
    expect(floating.textContent).toContain("暂停");
    await plugin.openTimer();
    expect(plugin.app.workspace.getRightLeaf).not.toHaveBeenCalled();
    unload(plugin, mock);
    expect(document.querySelector(".daylane-floating-timer")).toBeNull();
    expect(status.childElementCount).toBe(0);
  });
  it("展开控制保留尚未提交的时长，完成后等待手动开始下一轮", async () => {
    // 展开面板复用真实控件，保证每秒刷新不覆盖正在编辑的输入
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    // 点击时间即可展开，按 Escape 返回迷你条
    const label = document.querySelector(
      ".daylane-floating-label",
    ) as HTMLButtonElement;
    label.click();
    await vi.waitFor(() =>
      expect(label.getAttribute("aria-expanded")).toBe("true"),
    );
    // 本轮时长修改无需影响默认设置
    const input = document.querySelector(
      ".daylane-floating-detail input",
    ) as HTMLInputElement;
    input.value = "37";
    plugin.timer.changes.emit();
    expect(input.value).toBe("37");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(label.getAttribute("aria-expanded")).toBe("false");
    expect(plugin.timer.snapshot().status).toBe("idle");
    plugin.timer.select("focus", 1);
    plugin.timer.start();
    vi.setSystemTime(Date.now() + 60_001);
    plugin.timer.tick();
    expect(label.textContent).toContain("完成");
    plugin.timer.tick();
    expect(plugin.timer.snapshot().status).toBe("finished");
    (
      document.querySelector(".daylane-floating-toggle") as HTMLButtonElement
    ).click();
    await vi.waitFor(() =>
      expect(plugin.timer.snapshot().status).toBe("running"),
    );
    expect(plugin.timer.snapshot().minutes).toBe(25);
    await plugin.configure({ timerEnabled: false });
    expect(
      (document.querySelector(".daylane-floating-timer") as HTMLElement).hidden,
    ).toBe(true);
    await plugin.configure({ timerEnabled: true });
    expect(
      (document.querySelector(".daylane-floating-timer") as HTMLElement).hidden,
    ).toBe(false);
    unload(plugin, mock);
  });
  it("拖动在放下时保存比例位置，重载和窗口缩小后仍在屏幕内", async () => {
    // 通过指针事件触发实际拖动路径，而非直接改内部坐标
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    // 测试环境采用固定迷你条尺寸，窗口默认空间可直接计算
    const floating = document.querySelector(
      ".daylane-floating-timer",
    ) as HTMLElement;
    // 将鼠标事件补齐指针身份，兼容测试环境的 PointerEvent 支持差异
    const pointer = (name: string, x: number, y: number): Event => {
      // 统一主指针事件供窗口级监听识别
      const event = new MouseEvent(name, { clientX: x, clientY: y, button: 0 });
      Object.defineProperty(event, "pointerId", { value: 1 });
      return event;
    };
    floating
      .querySelector(".daylane-floating-handle")!
      .dispatchEvent(pointer("pointerdown", 5, 5));
    window.dispatchEvent(pointer("pointermove", 400, 240));
    expect(mock.data).toBeNull();
    window.dispatchEvent(pointer("pointerup", 400, 240));
    await vi.waitFor(() =>
      expect(mock.data).toMatchObject({ timerFloatingHidden: false }),
    );
    // 保存值应为合法的相对坐标
    const saved = structuredClone(mock.data) as {
      timerFloatingX: number;
      timerFloatingY: number;
    };
    expect(saved.timerFloatingX).toBeGreaterThan(0);
    expect(saved.timerFloatingX).toBeLessThanOrEqual(1);
    expect(saved.timerFloatingY).toBeGreaterThan(0);
    // 重载沿用保存位置和收起偏好
    const left = floating.style.left;
    unload(plugin, mock);
    // 新插件实例模拟 Obsidian 重载后的设置读取
    const next = pluginFixture();
    next.mock.data = saved;
    await next.plugin.onload();
    // 只应挂载一份悬浮条
    const restored = document.querySelector(
      ".daylane-floating-timer",
    ) as HTMLElement;
    expect(document.querySelectorAll(".daylane-floating-timer")).toHaveLength(
      1,
    );
    expect(restored.style.left).toBe(left);
    vi.stubGlobal("innerWidth", 400);
    vi.stubGlobal("innerHeight", 300);
    try {
      window.dispatchEvent(new Event("resize"));
      expect(parseFloat(restored.style.left)).toBeLessThanOrEqual(184);
      expect(parseFloat(restored.style.top)).toBeLessThanOrEqual(224);
    } finally {
      vi.unstubAllGlobals();
      unload(next.plugin, next.mock);
    }
  });
  it("卸载保留日历与番茄钟面板，并停止索引和午夜定时资源", async () => {
    // 使用生产生命周期验证用户布局保留与后台资源清理
    const { plugin, mock, leaves } = pluginFixture();
    await plugin.onload();
    await plugin.openCalendar(false);
    // 模拟用户已打开的独立番茄钟面板
    const timerLeaf = plugin.app.workspace.getRightLeaf(false)!;
    await timerLeaf.setViewState({ type: "daymark-chinese-calendar-timer" });
    // 保留卸载前的面板引用，确认宿主布局未被移除
    const retainedLeaves = [...leaves];
    // 核对索引服务与午夜定时器仍会清理
    const dispose = vi.spyOn(plugin.repository, "dispose");
    // 观察卸载是否取消已安排的午夜检查
    const clearTimeout = vi.spyOn(window, "clearTimeout");
    try {
      unload(plugin, mock);
      expect(plugin.app.workspace.detachLeavesOfType).not.toHaveBeenCalled();
      expect(leaves).toEqual(retainedLeaves);
      // 每个已打开的面板都应由宿主保留
      for (const leaf of leaves) expect(leaf.detach).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledOnce();
      expect(clearTimeout).toHaveBeenCalled();
    } finally {
      dispose.mockRestore();
      clearTimeout.mockRestore();
    }
  });
  it("监听先于首扫，命令含工作日志关联入口且默认恢复侧栏不重复", async () => {
    // 取得当前测试或业务边界，核对完整操作链
    const { plugin, mock, order, ready, leaves, expand } = pluginFixture();
    await plugin.onload();
    expect(order.indexOf("create")).toBeLessThan(order.indexOf("scan"));
    expect(mock.registeredCommands.map((command) => command.id)).toEqual([
      "open-sidebar",
      "open-calendar",
      "roll-to-today",
      "complete-today",
      "open-inbox",
      "insert-today-todo-links",
    ]);
    ready();
    await vi.waitFor(() =>
      expect(leaves[0].type).toBe("daymark-chinese-calendar-calendar"),
    );
    expect(expand).toHaveBeenCalled();
    expect(plugin.app.workspace.getLeftLeaf).toHaveBeenCalledWith(false);
    expect(leaves[0].getRoot()).toBe(plugin.app.workspace.leftSplit);
    await plugin.openCalendar(true, false);
    expect(leaves).toHaveLength(1);
    expect(leaves[0].setViewState).toHaveBeenCalledTimes(1);
    unload(plugin, mock);
  });
  it("旧右侧日历自动迁到左侧，保留大屏且不抢编辑焦点", async () => {
    // 还原旧版本已存在右侧日历的工作区
    const { plugin, mock, ready, leaves } = pluginFixture();
    await plugin.onload();
    // 旧日历需要在新左侧成功创建后才关闭
    const previous = plugin.app.workspace.getRightLeaf(true)!;
    await previous.setViewState({
      type: "daymark-chinese-calendar-calendar",
      state: { compact: true },
    });
    await plugin.openCalendar(false);
    ready();
    await vi.waitFor(() =>
      expect(
        leaves.some(
          (leaf) => leaf.getRoot() === plugin.app.workspace.leftSplit,
        ),
      ).toBe(true),
    );
    expect(previous.detach).toHaveBeenCalledOnce();
    expect(leaves).toHaveLength(2);
    expect(plugin.app.workspace.revealLeaf).toHaveBeenCalledTimes(1);
    await plugin.openCalendar(true, false);
    expect(leaves).toHaveLength(2);
    unload(plugin, mock);
  });
  it("左下方日历迁到文件列表标签组，不新建上下分区", async () => {
    // 模拟上次错误实现创建的左下方日历
    const { plugin, mock, ready, leaves } = pluginFixture();
    await plugin.onload();
    // split=true 表示分区，不能作为最终日历位置
    const previous = plugin.app.workspace.getLeftLeaf(true)!;
    await previous.setViewState({
      type: "daymark-chinese-calendar-calendar",
      state: { compact: true },
    });
    ready();
    await vi.waitFor(() => expect(previous.detach).toHaveBeenCalledOnce());
    expect(leaves).toHaveLength(1);
    expect(leaves[0].parent).not.toBe(previous.parent);
    expect(plugin.app.workspace.getLeftLeaf).toHaveBeenLastCalledWith(false);
    await plugin.openCalendar(true, false);
    expect(leaves).toHaveLength(1);
    expect(leaves[0].setViewState).toHaveBeenCalledOnce();
    unload(plugin, mock);
  });
  it("新版工作日与短音默认值，旧已移除字段不会保存回来", async () => {
    // 取得当前测试或业务边界，核对完整操作链
    const { plugin, mock } = pluginFixture();
    mock.data = {
      folder: "Daylane/Items",
      autoRollover: false,
      rolloverMode: "calendar",
      color: "blue",
      sound: false,
    };
    await plugin.onload();
    expect(plugin.getPreferences()).toMatchObject({
      rolloverMode: "workday",
      maxRollovers: 5,
      sound: true,
    });
    await plugin.save();
    expect(mock.data).not.toHaveProperty("autoRollover");
    expect(mock.data).not.toHaveProperty("color");
    unload(plugin, mock);
  });
  it("独立配置卡片不包含项目、颜色、周起始、取消或全局开关", async () => {
    // 取得当前测试或业务边界，核对完整操作链
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    // 读取偏好快照，验证默认行为与单项覆盖
    const settings = mock.tabs[0] as {
      display: () => void;
      containerEl: HTMLElement;
    };
    settings.display();
    // 编辑路径只是草稿，失焦不应提前切换事项索引目录
    const folder = settings.containerEl.querySelector<HTMLInputElement>(
      'input[aria-label="事项存储目录"]',
    )!;
    folder.value = "New/Items";
    folder.dispatchEvent(new Event("change"));
    expect(plugin.getPreferences().folder).toBe("Daylane/Items");
    // 显式保存后才应用新路径
    const save = settings.containerEl.querySelector<HTMLButtonElement>(
      ".daylane-folder-setting button",
    )!;
    save.click();
    await vi.waitFor(() => expect(save.disabled).toBe(false));
    expect(plugin.getPreferences().folder).toBe("New/Items");
    // 无效目录不改变已保存设置，保留草稿便于修正
    folder.value = "../Invalid";
    save.click();
    await vi.waitFor(() => expect(save.disabled).toBe(false));
    expect(plugin.getPreferences().folder).toBe("New/Items");
    expect(folder.value).toBe("../Invalid");
    expect(
      settings.containerEl.querySelectorAll(".daylane-settings-card"),
    ).toHaveLength(2);
    expect(settings.containerEl.textContent).toContain("重要事项");
    expect(settings.containerEl.textContent).toContain("独立番茄钟");
    // 逐项处理当前业务集合，保留每项自己的状态与结果
    for (const label of [
      "新事项颜色",
      "每周从周一",
      "显示已完成",
      "自动流转未完成待办",
    ])
      expect(settings.containerEl.textContent).not.toContain(label);
    unload(plugin, mock);
  });
  it("工作日志按完成状态分组插入当天所有事项，双链只显示标题", async () => {
    // 使用真实事项仓库，模拟宿主编辑器的光标插入边界
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    await plugin.repository.schedule(
      plugin.repository.items()[0],
      "2026-10-13",
    );
    await plugin.repository.create({ title: "今日乙", date: "2026-10-12" });
    // 高亮事项与普通事项应一并关联到日志
    const highlighted = await plugin.repository.create({
      title: "今日甲",
      date: "2026-10-12",
    });
    await plugin.repository.highlight(highlighted, true);
    await plugin.repository.create({
      title: "已完成",
      date: "2026-10-12",
      status: "completed",
    });
    await plugin.repository.create({ title: "未安排" });
    await plugin.repository.create({ title: "昨天", date: "2026-10-11" });
    // 捕获命令使用的插入文本，不触碰系统剪贴板
    const editor = { replaceSelection: vi.fn() };
    // 通过注册命令触发生产回调，而非直接调用内部实现
    const command = mock.registeredCommands.find(
      (entry) => entry.id === "insert-today-todo-links",
    )!;
    expect(command.callback).toBeUndefined();
    command.editorCallback!(editor);
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      "**已完成**\n- [[Daylane/Items/已完成|已完成]]\n\n**未完成**\n- [[Daylane/Items/今日甲|今日甲]]\n- [[Daylane/Items/今日乙|今日乙]]",
    );
    // 全部完成时仍可插入，未完成空组不产生多余的短横线
    await plugin.repository.status(
      plugin.repository.items().find((item) => item.title === "今日甲")!,
      "completed",
    );
    await plugin.repository.status(
      plugin.repository.items().find((item) => item.title === "今日乙")!,
      "completed",
    );
    editor.replaceSelection.mockClear();
    command.editorCallback!(editor);
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      "**已完成**\n- [[Daylane/Items/今日甲|今日甲]]\n- [[Daylane/Items/今日乙|今日乙]]\n- [[Daylane/Items/已完成|已完成]]\n\n**未完成**\n无",
    );
    // 跨午夜再次执行应使用新日期，而非插件加载时的日期
    vi.setSystemTime(new Date(2026, 9, 13, 0, 1));
    editor.replaceSelection.mockClear();
    command.editorCallback!(editor);
    expect(editor.replaceSelection).toHaveBeenCalledExactlyOnceWith(
      "**已完成**\n无\n\n**未完成**\n- [[Daylane/Items/事项|事项]]",
    );
    unload(plugin, mock);
  });
  it("无今日待办或扫描未完成时提示且不修改工作日志", async () => {
    // 空集合不能用空字符串替换用户正在选择的日志内容
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    await plugin.repository.schedule(plugin.repository.items()[0]);
    // 保存编辑器调用，确认失败前置条件不会造成内容丢失
    const editor = { replaceSelection: vi.fn() };
    // 编辑器专用命令无需查找或切换当前日历视图
    const command = mock.registeredCommands.find(
      (entry) => entry.id === "insert-today-todo-links",
    )!;
    command.editorCallback!(editor);
    expect(notices).toContain("今天没有待办事项");
    plugin.repository.progress.active = true;
    command.editorCallback!(editor);
    expect(notices).toContain("事项正在扫描，请稍后重试");
    expect(editor.replaceSelection).not.toHaveBeenCalled();
    unload(plugin, mock);
  });
  it("右键高亮和取消高亮更新笔记并切换菜单文案", async () => {
    // 通过公开菜单回调验证持久化链路
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    plugin.context(plugin.repository.items()[0], new MouseEvent("contextmenu"));
    Menu.last!.entries.find((entry) => entry.title === "高亮事项")!.action!();
    await vi.waitFor(() =>
      expect(plugin.repository.items()[0].highlighted).toBe(true),
    );
    plugin.context(plugin.repository.items()[0], new MouseEvent("contextmenu"));
    expect(Menu.last!.entries.map((entry) => entry.title)).not.toContain(
      "高亮事项",
    );
    Menu.last!.entries.find((entry) => entry.title === "取消高亮")!.action!();
    await vi.waitFor(() =>
      expect(plugin.repository.items()[0].highlighted).toBe(false),
    );
    unload(plugin, mock);
  });
  it("原生拖动解析同名笔记的完整路径，接口不可用时提示拖动失败", async () => {
    // 使用真实事项和同名文件验证拖动数据中的文件身份
    const { plugin, mock, storage } = pluginFixture();
    storage.files.set("另一个目录/事项.md", "");
    await plugin.onload();
    // 记录宿主原生拖动收到的实际文件和数据
    const dragData = { type: "file" };
    // 模拟拖动能力存在的 Obsidian 版本
    const manager = { dragFile: vi.fn(() => dragData), onDragStart: vi.fn() };
    mock.app.dragManager = manager;
    // jsdom 使用普通可取消事件即可验证宿主调用边界
    const event = new Event("dragstart", { cancelable: true }) as DragEvent;
    // 检查原生拖动同时携带可供编辑器识别的事项路径
    const setData = vi.fn();
    Object.defineProperty(event, "dataTransfer", { value: { setData } });
    // 使用索引记录的完整路径选择目标事项
    const item = plugin.repository.items()[0];
    expect(plugin.startItemDrag(item, event)).toBe(true);
    expect(manager.dragFile).toHaveBeenCalledWith(
      event,
      new TFile("Daylane/Items/事项.md"),
    );
    expect(manager.onDragStart).toHaveBeenCalledWith(event, dragData);
    expect(setData).toHaveBeenCalledWith(
      "application/x-daymark-item",
      "Daylane/Items/事项.md",
    );
    mock.app.dragManager = undefined;
    expect(plugin.startItemDrag(item, event)).toBe(false);
    expect(notices).toContain("当前无法拖动事项。");
    unload(plugin, mock);
  });
  it("Daymark 事项连续投到文末会逐条换行，其他投放仍由宿主处理", async () => {
    // 使用实际插件注册的扩展和真实 CodeMirror 文档状态
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    // 记录链接生成使用的是接收投放的笔记
    const generateMarkdownLink = vi.fn(() => "[[事项]]");
    mock.app.fileManager.generateMarkdownLink = generateMarkdownLink;
    // 模拟宿主普通投放处理器，检测插件是否正确让出事件
    const nativeDrop = vi.fn(() => true);
    // 给编辑器挂载不同于活动笔记的目标笔记
    const view = new EditorView({
      doc: "[[已有事项]]",
      extensions: [
        editorInfoField.init(() => ({ file: new TFile("索引/待办.md") })),
        EditorView.domEventHandlers({ drop: nativeDrop }),
        ...mock.editorExtensions,
      ],
      parent: document.body,
    });
    // jsdom 没有布局，落点坐标由测试转换为文档偏移
    const position = vi.spyOn(view, "posAtCoords");
    // 为每次投放构造对应的 Daymark 数据或普通文件拖动数据
    const drop = (path = "") => {
      // 使用 DOM 事件走真实的扩展优先级和默认行为处理
      const event = new MouseEvent("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", {
        value: {
          getData: (type: string) =>
            type === "application/x-daymark-item" ? path : "",
        },
      });
      view.contentDOM.dispatchEvent(event);
    };
    // 连续两次落在文末，中间无需主动回车
    const itemPath = "Daylane/Items/事项.md";
    position.mockImplementation(() => view.state.doc.length);
    drop(itemPath);
    drop(itemPath);
    expect(view.state.doc.toString()).toBe("[[已有事项]]\n[[事项]]\n[[事项]]");
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(generateMarkdownLink).toHaveBeenCalledWith(
      new TFile(itemPath),
      "索引/待办.md",
    );
    expect(nativeDrop).not.toHaveBeenCalled();
    drop();
    position.mockReturnValueOnce(2);
    drop(itemPath);
    view.dispatch({ changes: { from: view.state.doc.length, insert: "\n" } });
    drop(itemPath);
    expect(nativeDrop).toHaveBeenCalledTimes(3);
    expect(view.state.doc.toString()).toBe(
      "[[已有事项]]\n[[事项]]\n[[事项]]\n",
    );
    view.destroy();
    unload(plugin, mock);
  });
  it("右键菜单有改期和待办箱入口，不增加自动记录", async () => {
    // 取得当前测试或业务边界，核对完整操作链
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    // 读取当前事项快照，核对操作对象与排期状态
    const item = plugin.repository.items()[0];
    plugin.context(item, new MouseEvent("contextmenu"));
    expect(Menu.last?.entries.map((entry) => entry.title)).toContain(
      "选择日期……",
    );
    expect(Menu.last?.entries.map((entry) => entry.title)).not.toContain(
      "复制内部链接",
    );
    Menu.last!.entries.find((entry) => entry.title === "移入待办箱")!.action!();
    await vi.waitFor(() => expect(plugin.repository.inbox()).toHaveLength(1));
    expect(plugin.repository.inbox()[0].rolloverCount).toBe(0);
    unload(plugin, mock);
  });
  it("专注只保留一项，其余可展开，完成或结束后恢复列表", async () => {
    // 通过正式插件宿主与真实日历列表验证专注交互
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    // 准备当天的两个待办，另有一项用于验证查看其他日期
    const first = await plugin.repository.create({ title: "先做", date: "2026-10-12" });
    await plugin.repository.create({ title: "然后做", date: "2026-10-12" });
    await plugin.repository.create({ title: "明天看", date: "2026-10-13" });
    // 普通列表与同一日期的只读列表共享数据源
    const root = document.createElement("div");
    // 模拟只读内嵌日历，检查专注不会隐藏它的内容
    const readonlyRoot = document.createElement("div");
    document.body.append(root, readonlyRoot);
    // 两个面板独立挂载，也能收到同步的仓库变更
    const panel = new CalendarPanel(root, plugin);
    // 只读面板用于确认专注展示的作用范围
    const readonlyPanel = new CalendarPanel(readonlyRoot, plugin, { interactive: false });
    // 用右键菜单的实际动作启动或切换当前专注
    const start = (title: string): void => {
      [...root.querySelectorAll(".daylane-item-title")]
        .find((entry) => entry.textContent === title)!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      Menu.last!.entries.find((entry) => entry.title === "开始专注")!.action!();
    };
    start("先做");
    await vi.waitFor(() => expect(plugin.getFocusedPath()).toBe(first.path));
    expect(root.querySelectorAll(".daylane-item-focus")).toHaveLength(1);
    expect(readonlyRoot.querySelector(".daylane-item-focus")).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-date="2026-10-13"]')!.click();
    expect(root.querySelector(".daylane-item-title")?.textContent).toBe("明天看");
    expect(root.querySelector(".daylane-focus-others")).toBeNull();
    root.querySelector<HTMLButtonElement>('[data-date="2026-10-12"]')!.click();
    expect(root.querySelector(".daylane-item-focus")).not.toBeNull();
    // 使用浏览器原生 details 模拟临时展开，再验证数据刷新保留展开
    const group = root.querySelector<HTMLDetailsElement>(".daylane-focus-others")!;
    expect(group.open).toBe(false);
    group.open = true;
    await plugin.repository.highlight(first, true);
    expect(root.querySelector<HTMLDetailsElement>(".daylane-focus-others")!.open).toBe(true);
    start("然后做");
    await vi.waitFor(() =>
      expect(root.querySelector(".daylane-item-focus .daylane-item-title")?.textContent).toBe("然后做"),
    );
    expect(root.querySelector<HTMLDetailsElement>(".daylane-focus-others")!.open).toBe(false);
    // 完成第二项后检查普通列表及持久化完成状态
    root.querySelector<HTMLInputElement>(".daylane-item-focus input")!.click();
    await vi.waitFor(() => expect(plugin.getFocusedPath()).toBeUndefined());
    expect(root.querySelector(".daylane-focus-others")).toBeNull();
    expect(root.querySelectorAll(".daylane-item")).toHaveLength(2);
    expect(root.querySelector(".daylane-item.is-completed")?.textContent).toContain("然后做");
    start("先做");
    await vi.waitFor(() => expect(plugin.getFocusedPath()).toBe(first.path));
    root.querySelector<HTMLButtonElement>(".daylane-item-focus-controls button")!.click();
    await vi.waitFor(() => expect(plugin.getFocusedPath()).toBeUndefined());
    expect(root.querySelector(".daylane-item-focus")).toBeNull();
    expect(plugin.repository.items().find((item) => item.path === first.path)?.status).toBe("open");
    panel.dispose();
    readonlyPanel.dispose();
    unload(plugin, mock);
  });
  it("代码块错误隔离；只注册 daylane，不抢旧 Calendar Plus", async () => {
    // 取得当前测试或业务边界，核对完整操作链
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    expect([...mock.processors.keys()]).toEqual(["daylane"]);
    // 提供当前实例独立挂载容器，便于关闭后清理资源
    const root = document.createElement("div");
    // 保存代码块生命周期对象，显式验证挂载与卸载
    const children: { onload: () => void; onunload: () => void }[] = [];
    // 获取已注册代码块处理器，验证错误配置隔离
    const processor = mock.processors.get("daylane")!;
    processor("month: 2026-13", root, {
      addChild: (child) => children.push(child as (typeof children)[number]),
    });
    expect(root.textContent).toContain("配置错误");
    root.replaceChildren();
    processor("month: 2026-10\ninteractive: false", root, {
      addChild: (child) => children.push(child as (typeof children)[number]),
    });
    children[0].onload();
    expect(root.querySelectorAll(".daylane-day")).toHaveLength(42);
    children[0].onunload();
    expect(root.childElementCount).toBe(0);
    unload(plugin, mock);
  });
  it("配置保存失败回退；时长默认更改不截断正在运行的轮次", async () => {
    // 取得当前测试或业务边界，核对完整操作链
    const { plugin, mock } = pluginFixture();
    await plugin.onload();
    plugin.timer.select("focus", 37);
    plugin.timer.start();
    await plugin.configure({ focusMinutes: 45 });
    expect(plugin.timer.snapshot().minutes).toBe(37);
    mock.saveData = async () => {
      throw new Error("磁盘失败");
    };
    await expect(plugin.configure({ folder: "New/Items" })).rejects.toThrow(
      "磁盘失败",
    );
    expect(plugin.getPreferences().folder).toBe("Daylane/Items");
    unload(plugin, mock);
  });
  it("旧格式未确认迁移前不自动写入，仍可看到兼容事项", async () => {
    // 取得当前测试或业务边界，核对完整操作链
    const { plugin, mock, storage } = pluginFixture();
    storage.files.clear();
    storage.files.set(
      "Daylane/Items/旧.md",
      noteContent(
        {
          "calendar-plus-type": "important-event",
          date: "2026-10-09",
          status: "open",
          title: "旧",
        },
        "细节",
      ),
    );
    await plugin.onload();
    await plugin.checkRollover();
    expect(plugin.repository.items()[0].legacy).toBe(true);
    expect(storage.updates).toBe(0);
    unload(plugin, mock);
  });
});
