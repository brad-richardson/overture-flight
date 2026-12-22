/**
 * Like setTimeout, but only counts time in which the page is running. A phone
 * suspends the page and its workers together, and a normal timeout is then up
 * on return, before a worker had any chance to answer.
 *
 * Clear it with clearTimeout or clearInterval, which browsers treat alike.
 */
export function awakeTimeout(callback: () => void, ms: number, step = 1000): ReturnType<typeof setTimeout> {
  let ticksLeft = Math.ceil(ms / step);
  // A suspended page misses ticks, and gets at most one of them back
  const timer = setInterval(() => {
    if (--ticksLeft > 0) return;
    clearInterval(timer);
    callback();
  }, step);
  return timer;
}
