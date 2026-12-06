import { type JSX, Show, createEffect, createSignal, onCleanup } from "solid-js";
import { Portal } from "solid-js/web";

type Props = {
  children: JSX.Element;
};

function Tooltip(props: Props) {
  const [isVisible, setIsVisible] = createSignal(false);
  const [clickCount, setClickCount] = createSignal(0);
  // 气泡挂到 body 上再用 fixed 定位：卡片是 overflow-hidden + perspective(1200px)，
  // 留在卡片内部的绝对定位气泡会被裁掉上半截（fixed 也躲不掉，perspective 会让卡片
  // 成为 fixed 的包含块），只有挪出卡片这棵 DOM 树才彻底躲开裁剪。
  const [pos, setPos] = createSignal({ x: 0, y: 0, below: false });

  let triggerRef: HTMLDivElement | undefined;
  let bubbleRef: HTMLDivElement | undefined;

  const messages = [
    "Hi there!",
    "Clicked again?",
    "Still here?",
    "Persistent, aren't you?",
    "What's up?",
    "Again? Really?",
    "You're curious!",
    "Not cool!",
    "Give it a break!",
    "That's annoying!",
    "Hands off!",
    "No more clicks!",
    "Seriously?!",
    "Ouch! That hurts!",
    "You're persistent!",
    "Why the curiosity?",
    "I'm getting tired!",
    "I'm bored!",
    "Enough's enough!",
    "Find another hobby!",
    "Stop, please!",
    "Okay, last one!",
    "That's it, I'm done!",
  ];

  const currentMessage = () => {
    const count = clickCount();
    if (count >= messages.length) {
      return messages[messages.length - 1];
    }
    return messages[count];
  };

  // 气泡默认挂在按钮上方；上方空间不够（按钮贴着页面顶部）时翻到下方，
  // 横向再收一次，避免超出视口左右边缘
  const place = (height = 40, width = 0) => {
    if (!triggerRef) return;
    const rect = triggerRef.getBoundingClientRect();
    const gap = 10;
    const below = rect.top - height - gap < 0;
    const half = width / 2;
    const center = rect.left + rect.width / 2;
    const x = Math.min(
      Math.max(center, half + 8),
      Math.max(window.innerWidth - half - 8, half + 8),
    );
    setPos({
      x,
      y: below ? rect.bottom + gap : rect.top - gap,
      below,
    });
  };

  const show = () => {
    // 先按估算尺寸落位，避免第一帧闪到左上角；挂载后再用真实尺寸校正
    place();
    setIsVisible(true);
    requestAnimationFrame(() => {
      place(bubbleRef?.offsetHeight ?? 40, bubbleRef?.offsetWidth ?? 0);
    });
  };

  const hide = () => setIsVisible(false);

  // 气泡显示期间跟随页面滚动/窗口缩放重新定位
  createEffect(() => {
    if (!isVisible()) return;
    const reposition = () =>
      place(bubbleRef?.offsetHeight ?? 40, bubbleRef?.offsetWidth ?? 0);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    onCleanup(() => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    });
  });

  return (
    <div class="relative inline-block">
      <div
        ref={(el) => (triggerRef = el)}
        onMouseDown={() => {
          if (isVisible()) {
            hide();
            return;
          }
          setClickCount((count) => count + 1);
          show();
        }}
        onMouseUp={hide}
        onMouseLeave={hide}
        onTouchStart={() => {
          if (isVisible()) {
            hide();
            return;
          }
          setClickCount((count) => count + 1);
          show();
        }}
        onTouchEnd={hide}
      >
        {props.children}
      </div>

      <Show when={isVisible()}>
        <Portal>
          <div
            ref={(el) => (bubbleRef = el)}
            class={`fixed z-50 w-auto max-h-[70px] p-2 bg-black text-white text-center rounded-lg shadow-custom shadow-primary-500 border border-primary-500 whitespace-normal after:content-[''] after:block after:rotate-45 after:w-4 after:h-4 after:shadow-custom after:shadow-primary-500 after:absolute after:-translate-x-1/2 after:left-1/2 after:bg-black after:z-20 ${
              pos().below ? "after:-top-2" : "after:-bottom-2"
            }`}
            style={{
              left: `${pos().x}px`,
              top: `${pos().y}px`,
              transform: pos().below
                ? "translate(-50%, 0)"
                : "translate(-50%, -100%)",
            }}
          >
            <p class="w-max">{currentMessage()}</p>
          </div>
        </Portal>
      </Show>
    </div>
  );
}

export default Tooltip;
