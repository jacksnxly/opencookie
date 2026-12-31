/* global document, matchMedia, requestAnimationFrame, cancelAnimationFrame, ResizeObserver */
// Ported from direction B in the OpenCookie design prototype.
(() => {
  const film = document.querySelector('[data-draw="video"]');
  if (!film) return;

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return;

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const hills = ["#c4553f", "#7a2f4b", "#2c1a3f"];
  const stillFrame = 3500;
  let frame = 0;

  function paint(time) {
    const width = Math.max(1, film.clientWidth * 2);
    const height = Math.max(1, film.clientHeight * 2);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const seconds = time / 1000;
    const sky = context.createLinearGradient(0, 0, 0, height);
    sky.addColorStop(0, "#1b3a8f");
    sky.addColorStop(0.55, "#ff8a5c");
    sky.addColorStop(1, "#ffd9a0");
    context.fillStyle = sky;
    context.fillRect(0, 0, width, height);

    context.fillStyle = "#fff3d6";
    context.beginPath();
    context.arc(
      width * (0.62 + 0.05 * Math.sin(seconds / 6)),
      height * (0.42 + 0.03 * Math.cos(seconds / 5)),
      height * 0.13,
      0,
      Math.PI * 2,
    );
    context.fill();

    hills.forEach((colour, layer) => {
      context.fillStyle = colour;
      context.beginPath();
      context.moveTo(0, height);
      for (let x = 0; x <= width + 8; x += 8) {
        const wave =
          (x / width) * (4 + layer * 2) +
          seconds * (0.12 + layer * 0.12) +
          layer * 2;
        context.lineTo(
          x,
          height * (0.6 + layer * 0.12 + Math.sin(wave) * 0.07),
        );
      }
      context.lineTo(width, height);
      context.fill();
    });
  }

  function animate(time) {
    if (film.closest('[data-state="running"]')) paint(time);
    frame = requestAnimationFrame(animate);
  }

  function applyMotion() {
    cancelAnimationFrame(frame);
    if (motion.matches) paint(stillFrame);
    else frame = requestAnimationFrame(animate);
  }

  paint(stillFrame);
  film.append(canvas);
  new ResizeObserver(() => {
    if (motion.matches) paint(stillFrame);
  }).observe(film);
  motion.addEventListener("change", applyMotion);
  applyMotion();
})();
