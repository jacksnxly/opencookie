/* global document */
// Ported from direction B in the OpenCookie design prototype.
(() => {
  const map = document.querySelector('[data-draw="map"]');
  if (!map) return;

  const roads = [];
  for (let index = -2; index < 9; index += 1) {
    const x = index * 62;
    const y = index * 46;
    roads.push(
      `<path d="M${x} -20 L${x + 70} 420" stroke-width="${index % 3 ? 5 : 11}"/>`,
      `<path d="M-20 ${y} L520 ${y - 60}" stroke-width="${index % 4 ? 5 : 11}"/>`,
    );
  }

  map.innerHTML = `
    <svg viewBox="0 0 480 300" preserveAspectRatio="xMidYMid slice">
      <rect width="480" height="300" fill="var(--sky)"/>
      <path d="M-10 240 C120 190 180 300 300 230 S440 150 500 190 V310 H-10Z" fill="#4c9df0"/>
      <path d="M250 40 h92 l14 78 h-98z" fill="#a5d5ff"/>
      <g stroke="#d8edff" fill="none">${roads.join("")}</g>
      <path d="M92 210 L112 128 L236 112 L262 74 L338 66" fill="none" stroke="var(--on-colour)" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="338" cy="66" r="11" fill="var(--on-colour)" stroke="#fff" stroke-width="5"/>
    </svg>
  `;
})();
