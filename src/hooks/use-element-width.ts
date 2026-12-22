import { useLayoutEffect, useRef, useState } from "react";

/**
 * Measures an element's content-box width with a ResizeObserver and keeps it
 * in state. Used instead of viewport breakpoints wherever content width can
 * vary (fluid logo clamp, translated label text, changing option counts).
 *
 * Also listens to window resize: ResizeObserver delivery is tied to frame
 * production, which can be deferred (e.g. headless automation resuming a
 * render pipeline), while the resize event is not.
 */
export function useElementWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  return [ref, width] as const;
}
