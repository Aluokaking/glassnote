import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useLiquidLayout } from "./LiquidTheme";

export type QualityOption = { value: string; label: string };

export function QualitySelect({
  ariaLabel,
  value,
  onChange,
  options,
}: {
  ariaLabel: string;
  value: string;
  onChange: (value: string) => void;
  options: QualityOption[];
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const selected = options[selectedIndex] ?? options[0];

  const showMenu = (index = selectedIndex) => {
    setActiveIndex(index);
    setOpen(true);
  };

  const choose = (option: QualityOption) => {
    onChange(option.value);
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  useLayoutEffect(() => {
    const panel = menu.current, anchor = trigger.current?.parentElement;
    const list = panel?.querySelector<HTMLElement>(".quality-select-options");
    if (!open || !panel || !anchor || !list) return;
    const reposition = () => {
      // Anchor to the layout box so the button's press spring cannot move the menu.
      const bounds = anchor.getBoundingClientRect();
      const width = Math.min(Math.max(170, bounds.width), innerWidth - 16);
      panel.style.width = width + "px";
      const height = list.scrollHeight + panel.offsetHeight - panel.clientHeight;
      const below = innerHeight - bounds.bottom - 14;
      const above = bounds.top - 14;
      const up = height > below && above > below;
      panel.style.maxHeight = Math.max(0, up ? above : below) + "px";
      panel.style.left = Math.max(8, Math.min(bounds.right - width, innerWidth - width - 8)) + "px";
      panel.style.top = (up ? bounds.top - panel.offsetHeight - 6 : bounds.bottom + 6) + "px";
      panel.style.transformOrigin = up ? "bottom right" : "top right";
    };
    reposition();
    const outsidePointer = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || trigger.current?.contains(target) || menu.current?.contains(target)) return;
      setOpen(false);
    };
    const closeOnScroll = (event: Event) => {
      if (event.target instanceof Element && event.target.contains(anchor)) setOpen(false);
    };
    document.addEventListener("pointerdown", outsidePointer, true);
    document.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("pointerdown", outsidePointer, true);
      document.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open, options.length]);

  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);
  useLiquidLayout(open);

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) showMenu(selectedIndex);
      else setActiveIndex((index) => Math.max(0, Math.min(options.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
    } else if ((event.key === "Home" || event.key === "End") && open) {
      event.preventDefault();
      setActiveIndex(event.key === "Home" ? 0 : options.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) showMenu();
      else if (options[activeIndex]) choose(options[activeIndex]);
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === "Tab" && open) {
      setOpen(false);
    }
  };

  const portalRoot = document.querySelector(".app-shell") ?? document.body;

  return (
    <div className="quality-selector">
      <button
        ref={trigger}
        type="button"
        className="quality-select-trigger"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls="online-quality-listbox"
        aria-activedescendant={open ? "online-quality-option-" + activeIndex : undefined}
        onClick={() => open ? setOpen(false) : showMenu()}
        onKeyDown={onTriggerKeyDown}
      >
        <span>{selected?.label ?? value}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && createPortal(
        <div
          ref={menu}
          id="online-quality-listbox"
          className="quality-select-menu"
          data-glass-skip=""
          role="listbox"
          aria-label={ariaLabel}
        >
          <div className="quality-select-options" role="presentation">
            {options.map((option, index) => (
              <div
                key={option.value}
                id={"online-quality-option-" + index}
                className="quality-select-option"
                role="option"
                aria-selected={index === selectedIndex}
                data-active={index === activeIndex}
                tabIndex={-1}
                onPointerDown={(event) => event.preventDefault()}
                onPointerMove={() => setActiveIndex(index)}
                onClick={() => choose(option)}
              >
                <span>{option.label}</span>
                {index === selectedIndex && <Check aria-hidden="true" />}
              </div>
            ))}
          </div>
        </div>,
        portalRoot,
      )}
    </div>
  );
}
