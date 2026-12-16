import { EventWidget } from '@nodegui/nodegui/dist/lib/core/EventWidget';
import addon from '@nodegui/nodegui/dist/lib/utils/addon';

/**
 * NodeGui asks every widget that has an event emitter about every event, twice, and each time nobody
 * listens for it that costs a C++ exception. With the Light Show behind the panels everything is
 * painted again for each of its frames, and those exceptions were a sixth of the work. So:
 * - plain widgets and labels (most of the window) only get their emitter once something listens to them;
 * - the other kinds listen for being painted, and answer at once when nobody here wants to know.
 *
 * Takes effect for widgets made after this module is loaded.
 */
type Emit = ((name: string, event: unknown, after: boolean, result: boolean) => boolean) & { emitter: NodeJS.EventEmitter };
interface Native {
  initNodeEventEmitter(emit: Emit): void;
  subscribeToQtEvent(name: string): boolean;
}

const LATER = ['QWidget', 'QLabel'];
const NOW = ['QMainWindow', 'QMenuBar', 'QStatusBar', 'QPushButton', 'QComboBox', 'QSlider', 'QCheckBox', 'QScrollArea', 'QTreeWidget', 'QListWidget', 'QLineEdit', 'QSpinBox'];

/** What turns on the emitter of a widget that has none yet. */
const waiting = new WeakMap<object, () => void>();

/** Answers for paint events without listeners, without making anything for them. */
function quiet(emit: Emit): Emit {
  const { emitter } = emit;
  const fast: Emit = Object.assign((name: string, event: unknown, after: boolean, result: boolean) => {
    if (name === 'Paint' && !emitter.listenerCount(after ? 'Paint_after' : 'Paint')) return after && result;
    return emit(name, event, after, result);
  }, { emitter });
  return fast;
}

for (const name of [...LATER, ...NOW]) {
  addon[name] = new Proxy(addon[name], {
    construct(Type, args) {
      const native = new Type(...args) as Native;
      const init = native.initNodeEventEmitter.bind(native);
      const start = (emit: Emit) => {
        init(quiet(emit));
        native.subscribeToQtEvent('Paint');
      };
      Object.defineProperty(native, 'initNodeEventEmitter', {
        value: LATER.includes(name) ? (emit: Emit) => void waiting.set(native, () => start(emit)) : start,
        configurable: true,
      });
      return native;
    },
  });
}

const listen = EventWidget.prototype.addEventListener;
EventWidget.prototype.addEventListener = function (this: EventWidget<never>, ...args: Parameters<typeof listen>) {
  const { native } = this as unknown as { native: object };
  waiting.get(native)?.();
  waiting.delete(native);
  return listen.apply(this, args);
} as typeof listen;
