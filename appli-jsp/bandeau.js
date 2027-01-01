/* Bandeau illustré et animé de l'appli JSP (v1.26)
 * Scène vectorielle : saison × moment de la journée (aube, jour, crépuscule, nuit) × jour spécial.
 * Moments calculés pour Truchtersheim (lever et coucher du soleil), sans connexion.
 * Les animations continuent sans à-coup quand l'écran se redessine (décalage --dt). */
(function () {
  'use strict';
  const LAT = 48.6606, LON = 7.6066;
  const SKY = {
    'printemps,jour': ['#4F9FEA', '#CFE8FF'], 'ete,jour': ['#1B86E0', '#9ED9FF'], 'automne,jour': ['#7EA3D1', '#F7D49A'], 'hiver,jour': ['#93A9C2', '#EDF2F7'],
    'printemps,aube': ['#41508F', '#F6B48A'], 'ete,aube': ['#4A63A8', '#FFC48C'], 'automne,aube': ['#4B3E78', '#F4A261'], 'hiver,aube': ['#56668C', '#F3C6B0'],
    'printemps,crepuscule': ['#2E2A66', '#F28B6B'], 'ete,crepuscule': ['#312E81', '#FB923C'], 'automne,crepuscule': ['#2A1E4F', '#E76F51'], 'hiver,crepuscule': ['#2B2F55', '#E8A6A0'],
    'printemps,nuit': ['#0B1533', '#2A4380'], 'ete,nuit': ['#08102C', '#2C4391'], 'automne,nuit': ['#130F2B', '#3D315F'], 'hiver,nuit': ['#0A1120', '#2E4259']
  };
  const HILL = { printemps: ['#A6E0A0', '#5DB964'], ete: ['#93C953', '#5C9E32'], automne: ['#E2A65C', '#B9791F'], hiver: ['#E4EBF2', '#F8FAFC'] };
  const VOILE = { jour: 0, aube: .22, crepuscule: .3, nuit: .42 };
  const NAVY = '#1F2C66', NAVY2 = '#19234F', GRIS = '#AEB6C2', CASQUE = '#FF6A00';
  const f = n => String(Math.round(n * 10) / 10);
  const d = s => 'style="animation-delay:calc(' + s + 's - var(--dt,0s))"';
  // petit générateur pseudo-aléatoire, pour que la scène soit la même à chaque affichage
  function rnd(seed) { let x = seed % 2147483647; if (x <= 0) x += 2147483646; return (a, b) => { x = x * 16807 % 2147483647; return a + (x - 1) / 2147483646 * (b - a); }; }
  const pick = (r, l) => l[Math.floor(r(0, l.length - .001))];
  function rays(x, y, r1, r2, n) { let o = ''; for (let i = 0; i < (n || 12); i++) { const a = i * 2 * Math.PI / (n || 12); o += '<line x1="' + f(x + r1 * Math.cos(a)) + '" y1="' + f(y + r1 * Math.sin(a)) + '" x2="' + f(x + r2 * Math.cos(a)) + '" y2="' + f(y + r2 * Math.sin(a)) + '"/>'; } return o; }
  const sun = (x, y, r, c1, c2) => '<circle cx="' + x + '" cy="' + y + '" r="' + (r + 9) + '" fill="' + c1 + '" opacity=".35" class="b-lueur"/><g class="b-spin" stroke="' + c2 + '" stroke-width="3" stroke-linecap="round">' + rays(x, y, r + 4, r + 10) + '</g><circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c2 + '"/><circle cx="' + (x - 2) + '" cy="' + (y - 2) + '" r="' + (r - 4) + '" fill="' + c1 + '"/>';
  const moon = (x, y, u) => '<mask id="blune' + u + '"><rect x="0" y="0" width="390" height="150" fill="#fff"/><circle cx="' + (x + 6) + '" cy="' + (y - 4) + '" r="10" fill="#000"/></mask><circle cx="' + x + '" cy="' + y + '" r="20" fill="#FEF3C7" opacity=".12" class="b-lueur"/><circle cx="' + x + '" cy="' + y + '" r="11" fill="#FEF3C7" mask="url(#blune' + u + ')"/>';
  function stars(r, n) { let o = ''; for (let i = 0; i < n; i++) { const x = r(8, 380), y = r(6, 88), rr = r(.7, 1.5), dl = r(0, 3); if (x < 290 && y < 60) continue; o += '<circle cx="' + f(x) + '" cy="' + f(y) + '" r="' + f(rr) + '" fill="#fff" class="b-tw" ' + d(-f(dl)) + '/>'; } return o; }
  const cloud = (x, y, s, c, op) => '<g class="b-drift" opacity="' + op + '"><g transform="translate(' + x + ' ' + y + ') scale(' + s + ')" fill="' + c + '"><ellipse cx="0" cy="0" rx="16" ry="7"/><circle cx="-6" cy="-4" r="7"/><circle cx="5" cy="-6" r="9"/></g></g>';
  function tree(saison, r) {
    const x = 338, b = 120;
    let o = '<path d="M' + (x - 5) + ' ' + b + ' L' + (x - 3) + ' ' + (b - 44) + ' L' + (x + 3) + ' ' + (b - 44) + ' L' + (x + 5) + ' ' + b + ' Z" fill="#7A4A2A"/>';
    o += '<path d="M' + x + ' ' + (b - 30) + ' Q' + (x - 10) + ' ' + (b - 40) + ' ' + (x - 20) + ' ' + (b - 52) + ' M' + x + ' ' + (b - 34) + ' Q' + (x + 12) + ' ' + (b - 44) + ' ' + (x + 22) + ' ' + (b - 54) + ' M' + x + ' ' + (b - 42) + ' L' + (x + 1) + ' ' + (b - 64) + '" stroke="#7A4A2A" stroke-width="3" fill="none" stroke-linecap="round"/>';
    if (saison === 'hiver') return o + '<path d="M' + (x - 14) + ' ' + (b - 46) + ' L' + (x - 24) + ' ' + (b - 44) + ' M' + (x + 16) + ' ' + (b - 48) + ' L' + (x + 26) + ' ' + (b - 46) + ' M' + x + ' ' + (b - 56) + ' L' + (x - 9) + ' ' + (b - 66) + ' M' + (x + 1) + ' ' + (b - 60) + ' L' + (x + 10) + ' ' + (b - 70) + '" stroke="#7A4A2A" stroke-width="2" fill="none" stroke-linecap="round"/>' +
      '<path d="M' + (x - 11) + ' ' + (b - 42) + ' Q' + (x - 16) + ' ' + (b - 47) + ' ' + (x - 20) + ' ' + (b - 53) + ' M' + (x + 13) + ' ' + (b - 46) + ' Q' + (x + 18) + ' ' + (b - 50) + ' ' + (x + 22) + ' ' + (b - 55) + '" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round"/>';
    const cols = { printemps: ['#6CC070', '#5AB35F', '#7ACB7D'], ete: ['#3E9B45', '#2F8A39', '#4BA852'], automne: ['#E07A2E', '#D9480F', '#F2A541'] }[saison];
    [[0, -52, 19], [-15, -44, 14], [15, -44, 14], [-6, -36, 12], [9, -34, 12], [0, -64, 11]].forEach((c, i) => { o += '<circle cx="' + (x + c[0]) + '" cy="' + (b + c[1]) + '" r="' + c[2] + '" fill="' + cols[i % 3] + '"/>'; });
    if (saison === 'printemps') {
      for (let i = 0; i < 16; i++) o += '<circle cx="' + f(x + r(-26, 26)) + '" cy="' + f(b + r(-70, -30)) + '" r="' + f(r(1.8, 2.8)) + '" fill="' + pick(r, ['#F9A8D4', '#FBCFE8', '#fff']) + '"/>';
      for (let i = 0; i < 5; i++) o += '<ellipse cx="' + f(x + r(-20, 20)) + '" cy="' + (b - 44) + '" rx="2.2" ry="1.4" fill="#F9A8D4" class="b-fall" style="animation-duration:' + f(r(6, 9)) + 's;animation-delay:calc(' + (-f(r(0, 7))) + 's - var(--dt,0s))"/>';
    }
    if (saison === 'ete') for (let i = 0; i < 7; i++) o += '<circle cx="' + f(x + r(-22, 22)) + '" cy="' + f(b + r(-66, -32)) + '" r="2.3" fill="#DC2626"/>';
    if (saison === 'automne') for (let i = 0; i < 6; i++) o += '<path d="M0 -3 Q3 0 0 3 Q-3 0 0 -3Z" transform="translate(' + f(x + r(-24, 18)) + ' ' + (b - 42) + ')" fill="' + pick(r, ['#E07A2E', '#D9480F', '#F2A541']) + '" class="b-fall" style="animation-duration:' + f(r(7, 10)) + 's;animation-delay:calc(' + (-f(r(0, 8))) + 's - var(--dt,0s))"/>';
    return o;
  }
  // Le FPT : la bande réfléchissante suit la carrosserie (découpée à sa forme)
  const CAISSE = 'M150 107 Q150 104 153 104 H228 V135 H150 Z', CABINE = 'M228 135 V112 Q228 106 234 106 H252 Q258 106 261 113 L264 121 V135 Z';
  function truck(u, hiver, allume) {
    let o = '<clipPath id="bcarr' + u + '"><path d="' + CAISSE + '"/><path d="' + CABINE + '"/></clipPath><path d="' + CAISSE + '" fill="#D62828"/><path d="' + CABINE + '" fill="#D62828"/>';
    o += '<path d="M150 104 H228 V109 H150 Z M228 106 H252 Q258 106 261 113 L262 116 H228 Z" fill="#E53935" clip-path="url(#bcarr' + u + ')"/>';
    for (let x = 160; x < 226; x += 10) o += '<path d="M' + x + ' 109 V120" stroke="#B51D1D" stroke-width="1.4" stroke-linecap="round"/>';
    o += '<g clip-path="url(#bcarr' + u + ')"><path d="M148 122 H230 L266 119 V124.5 L230 127.5 H148 Z" fill="#F1F5F9"/><path d="M148 127.5 H230 L266 124.5 V126.5 L230 129.5 H148 Z" fill="#FACC15"/></g>';
    o += '<path d="M241 110 H252 Q255 110 257 114 L259 120 H241 Z" fill="' + (allume ? '#FDE68A' : '#BFE3F5') + '"/><path d="M236 121 V131" stroke="#B51D1D" stroke-width="1.2"/>';
    o += '<rect x="156" y="99" width="58" height="3" rx="1" fill="#CBD5E1"/>'; for (let x = 160; x < 214; x += 8) o += '<rect x="' + x + '" y="98" width="1.5" height="5" fill="#94A3B8"/>';
    o += '<rect x="262" y="129" width="5" height="6" rx="1" fill="#475569"/><circle cx="263" cy="125" r="2" fill="#FEF08A"/>';
    o += '<circle cx="174" cy="137" r="7.5" fill="#1F2937"/><circle cx="174" cy="137" r="3" fill="#9CA3AF"/><circle cx="246" cy="137" r="7.5" fill="#1F2937"/><circle cx="246" cy="137" r="3" fill="#9CA3AF"/>';
    if (hiver) o += '<path d="M151 104 Q190 99 228 104 M229 106 Q244 102 256 107" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round"/>';
    return o;
  }
  function lights(m) {
    let o = '<rect x="233" y="102" width="9" height="4" rx="1.5" fill="#3B82F6" class="b-gyro"/><rect x="245" y="102" width="9" height="4" rx="1.5" fill="#3B82F6" class="b-gyro" ' + d(-.6) + '/>';
    if (m === 'nuit') o += '<circle cx="237" cy="104" r="7" fill="#60A5FA" opacity=".35" class="b-gyro"/><circle cx="250" cy="104" r="7" fill="#60A5FA" opacity=".35" class="b-gyro" ' + d(-.6) + '/>';
    if (m === 'nuit' || m === 'crepuscule') o += '<path d="M265 123 L312 116 L312 136 Z" fill="#FEF9C3" opacity="' + (m === 'nuit' ? '.28' : '.18') + '"/><path d="M241 110 H252 Q255 110 257 114 L259 120 H241 Z" fill="#FDE68A" opacity=".9"/>';
    return o;
  }
  // Les JSP : tenue marine, bande grise au niveau du torse (découpée à la veste, reprise sur les manches), casque orange fluo
  function jsp(x, skin, pose, u, tete) {
    const b = 144, k = 'bj' + u + x, T = 'M' + (x - 6.5) + ' ' + (b - 14) + ' V' + (b - 24.5) + ' Q' + (x - 6.5) + ' ' + (b - 29) + ' ' + (x - 2) + ' ' + (b - 29) + ' H' + (x + 2) + ' Q' + (x + 6.5) + ' ' + (b - 29) + ' ' + (x + 6.5) + ' ' + (b - 24.5) + ' V' + (b - 14) + ' Z';
    let o = '<clipPath id="' + k + '"><path d="' + T + '"/></clipPath>';
    o += '<rect x="' + (x - 5.5) + '" y="' + (b - 3) + '" width="5" height="3" rx="1.2" fill="#111827"/><rect x="' + (x + .5) + '" y="' + (b - 3) + '" width="5" height="3" rx="1.2" fill="#111827"/>';
    o += '<rect x="' + (x - 5) + '" y="' + (b - 14) + '" width="4.4" height="12" rx="1.6" fill="' + NAVY2 + '"/><rect x="' + (x + .6) + '" y="' + (b - 14) + '" width="4.4" height="12" rx="1.6" fill="' + NAVY2 + '"/>';
    const bras = (bx, by, wave) => { const g = '<rect x="' + (bx - 1.8) + '" y="' + by + '" width="3.6" height="12.5" rx="1.8" fill="' + NAVY + '"/><rect x="' + (bx - 1.8) + '" y="' + (by + 5) + '" width="3.6" height="2.6" fill="' + GRIS + '"/><circle cx="' + bx + '" cy="' + (by + 13.2) + '" r="1.9" fill="' + skin + '"/>';
      return wave ? '<g class="b-wave" style="transform-origin:' + bx + 'px ' + (by + 1) + 'px"><g transform="rotate(180 ' + bx + ' ' + (by + 1) + ')">' + g + '</g></g>' : g; };
    if (pose === 'wave') o += bras(x - 7.6, b - 27.5) + bras(x + 7.6, b - 27.5, true);
    else if (pose === 'lance') o += bras(x - 7.6, b - 27.5) + '<rect x="' + (x + 2) + '" y="' + (b - 23) + '" width="12" height="3.6" rx="1.8" fill="' + NAVY + '"/><rect x="' + (x + 8) + '" y="' + (b - 23) + '" width="2.6" height="3.6" fill="' + GRIS + '"/><rect x="' + (x + 13) + '" y="' + (b - 22.5) + '" width="7" height="2.6" rx="1" fill="#9CA3AF"/>';
    else o += bras(x - 7.6, b - 27.5) + bras(x + 7.6, b - 27.5);
    o += '<path d="' + T + '" fill="' + NAVY + '"/><g clip-path="url(#' + k + ')"><rect x="' + (x - 8) + '" y="' + (b - 22.5) + '" width="16" height="3.2" fill="' + GRIS + '"/><rect x="' + (x - 8) + '" y="' + (b - 22.5) + '" width="16" height=".8" fill="#D7DCE3"/><path d="M' + (x - 2) + ' ' + (b - 29) + ' L' + x + ' ' + (b - 26.5) + ' L' + (x + 2) + ' ' + (b - 29) + '" stroke="' + NAVY2 + '" stroke-width="1" fill="none"/></g>';
    o += '<circle cx="' + x + '" cy="' + (b - 33.5) + '" r="4.8" fill="' + skin + '"/><circle cx="' + (x - 1.7) + '" cy="' + (b - 33) + '" r=".65" fill="#1F2937"/><circle cx="' + (x + 1.7) + '" cy="' + (b - 33) + '" r=".65" fill="#1F2937"/>';
    if (tete === 'bonnet') o += '<path d="M' + (x - 6) + ' ' + (b - 36) + ' Q' + (x - 1) + ' ' + (b - 47) + ' ' + (x + 9) + ' ' + (b - 42) + ' L' + (x + 6) + ' ' + (b - 36) + ' Z" fill="#DC2626"/><rect x="' + (x - 6.5) + '" y="' + (b - 37.5) + '" width="13" height="2.6" rx="1.3" fill="#fff"/><circle cx="' + (x + 9) + '" cy="' + (b - 42) + '" r="1.9" fill="#fff"/>';
    else {
      o += '<path d="M' + (x - 5.8) + ' ' + (b - 35.5) + ' Q' + (x - 5.8) + ' ' + (b - 42.5) + ' ' + x + ' ' + (b - 42.5) + ' Q' + (x + 5.8) + ' ' + (b - 42.5) + ' ' + (x + 5.8) + ' ' + (b - 35.5) + ' Z" fill="' + CASQUE + '"/><path d="M' + (x - 3.6) + ' ' + (b - 38) + ' Q' + (x - 2.8) + ' ' + (b - 41) + ' ' + x + ' ' + (b - 41.3) + '" stroke="#FFA24D" stroke-width="1.3" fill="none" stroke-linecap="round"/><rect x="' + (x - 7) + '" y="' + (b - 36.3) + '" width="14" height="1.9" rx=".9" fill="#E55A00"/>';
      if (tete === 'couronne') o += '<path d="M' + (x - 4.5) + ' ' + (b - 42) + ' L' + (x - 4.5) + ' ' + (b - 47) + ' L' + (x - 2.2) + ' ' + (b - 44.5) + ' L' + x + ' ' + (b - 48.5) + ' L' + (x + 2.2) + ' ' + (b - 44.5) + ' L' + (x + 4.5) + ' ' + (b - 47) + ' L' + (x + 4.5) + ' ' + (b - 42) + ' Z" fill="#FACC15" stroke="#CA8A04" stroke-width=".7"/>';
    }
    return o;
  }
  // ----- Jours spéciaux
  const feu = (x, y, cols, dl, r) => cols.map((c, i) => '<g class="b-boom" ' + d(-f(dl + i * .35)) + '><g stroke="' + c + '" stroke-width="1.8" stroke-linecap="round">' + rays(x, y, 3 + i, r + i * 2, 10) + '</g><circle cx="' + x + '" cy="' + y + '" r="1.6" fill="' + c + '"/></g>').join('');
  const bandeau = t => '<rect x="160" y="107.5" width="60" height="11" rx="2" fill="#fff"/><text x="190" y="115.6" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="6.6" font-weight="800" fill="#B91C1C">' + t + '</text>';
  const RUB = 'M-5 11 L2.5 -2.5 C5.5 -7.5 3 -11 0 -11 C-3 -11 -5.5 -7.5 -2.5 -2.5 L5 11';
  const ruban = (x, y, c) => '<g transform="translate(' + x + ' ' + y + ')"><path d="' + RUB + '" stroke="#fff" stroke-width="5" fill="none" stroke-linejoin="round" stroke-linecap="round"/><path d="' + RUB + '" stroke="' + c + '" stroke-width="3.2" fill="none" stroke-linejoin="round" stroke-linecap="round"/></g>';
  function sapin(x, b) {
    let o = '<rect x="' + (x - 2) + '" y="' + (b - 5) + '" width="4" height="5" fill="#7A4A2A"/>';
    [[26, 12], [20, 11], [13, 10]].forEach((t, i) => { const y0 = b - 5 - i * 8; o += '<path d="M' + (x - t[0] / 2) + ' ' + y0 + ' L' + x + ' ' + (y0 - t[1] - 4) + ' L' + (x + t[0] / 2) + ' ' + y0 + ' Z" fill="' + ['#166534', '#15803D', '#16A34A'][i] + '"/>'; });
    [[-7, -8, '#EF4444'], [6, -10, '#FACC15'], [-3, -16, '#60A5FA'], [4, -20, '#EF4444'], [0, -26, '#FACC15'], [-8, -12, '#F472B6']].forEach((p, j) => { o += '<circle cx="' + (x + p[0]) + '" cy="' + (b + p[1]) + '" r="1.6" fill="' + p[2] + '" class="b-tw" ' + d(-j * .4) + '/>'; });
    return o + '<path d="M' + x + ' ' + (b - 41) + ' l1.2 2.6 2.8.3 -2.1 1.9 .6 2.8 -2.5-1.4 -2.5 1.4 .6-2.8 -2.1-1.9 2.8-.3z" fill="#FDE047"/>';
  }
  function fanions(cols) {
    let o = '<path d="M250 102 Q293 120 336 92" stroke="#475569" stroke-width=".8" fill="none"/>';
    for (let i = 1; i < 10; i++) { const t = i / 10, px = (1 - t) * (1 - t) * 250 + 2 * (1 - t) * t * 293 + t * t * 336, py = (1 - t) * (1 - t) * 102 + 2 * (1 - t) * t * 120 + t * t * 92; o += '<path d="M' + f(px - 3) + ' ' + f(py) + ' L' + f(px + 3) + ' ' + f(py) + ' L' + f(px) + ' ' + f(py + 6) + ' Z" fill="' + cols[i % cols.length] + '"/>'; }
    return o;
  }
  const notes = () => [[100, 100], [116, 96], [300, 96], [288, 92]].map((p, i) => '<g class="b-note" ' + d(-i * .9) + '><ellipse cx="' + p[0] + '" cy="' + p[1] + '" rx="2.6" ry="1.9" fill="#fff" transform="rotate(-20 ' + p[0] + ' ' + p[1] + ')"/><path d="M' + (p[0] + 2.3) + ' ' + p[1] + ' V' + (p[1] - 10) + ' Q' + (p[0] + 6) + ' ' + (p[1] - 9) + ' ' + (p[0] + 6.3) + ' ' + (p[1] - 5) + '" stroke="#fff" stroke-width="1.2" fill="none"/></g>').join('');
  const oeuf = (x, y, c, c2) => '<ellipse cx="' + x + '" cy="' + y + '" rx="3" ry="4" fill="' + c + '"/><path d="M' + (x - 3) + ' ' + y + ' H' + (x + 3) + '" stroke="' + c2 + '" stroke-width="1.4"/>';
  const cloche = () => '<g class="b-vol"><g transform="translate(120 84)"><path d="M-6 5 Q-6 -6 0 -7 Q6 -6 6 5 L8 7 H-8 Z" fill="#FACC15" stroke="#CA8A04" stroke-width=".8"/><circle cx="0" cy="8.5" r="1.8" fill="#CA8A04"/><path d="M-3 -7 Q-9 -12 -12 -8 Q-8 -6 -3 -7 M3 -7 Q9 -12 12 -8 Q8 -6 3 -7" fill="#EF4444"/></g></g>';
  const colombe = (x, y, dl) => '<g class="b-vol" ' + d(-dl) + '><g transform="translate(' + x + ' ' + y + ')"><path d="M0 0 C4 -4 8 -4 10 -1 L14 -3 L12 1 C9 4 3 4 0 0 Z" fill="#fff"/><path d="M4 -1 C5 -7 9 -9 11 -8 C9 -5 8 -3 6 -1Z" fill="#E5E7EB" class="b-aile"/></g></g>';
  const moustache = (x, y, s) => '<path transform="translate(' + x + ' ' + y + ') scale(' + s + ')" d="M0 0 C-3 -4 -8 -4 -11 0 C-8 -1 -5 1 0 2 C5 1 8 -1 11 0 C8 -4 3 -4 0 0 Z" fill="#3B2416"/>';
  function guirlande() { let o = '', i = 0; for (let x = 154; x < 228; x += 7, i++) o += '<circle cx="' + x + '" cy="105" r="1.6" fill="' + ['#FACC15', '#22C55E', '#60A5FA', '#F472B6'][i % 4] + '" class="b-tw" ' + d(-f(i * .3)) + '/>'; return o; }
  const panneau = () => '<rect x="37" y="102" width="3" height="31" fill="#78716C"/><rect x="12" y="88" width="54" height="22" rx="3" fill="#fff" stroke="#B91C1C" stroke-width="1.6"/><text x="39" y="98" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="7.2" font-weight="800" fill="#B91C1C">ON RECRUTE !</text><text x="39" y="106" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="6" font-weight="700" fill="#1F2C66">Deviens JSP</text>';
  const drapeau = () => '<path d="M226 104 V88" stroke="#94A3B8" stroke-width="1"/><rect x="226" y="88" width="4" height="7" fill="#1D4ED8"/><rect x="230" y="88" width="4" height="7" fill="#fff"/><rect x="234" y="88" width="4" height="7" fill="#DC2626"/>';
  /** La scène : largeur W (le décor s'étire, les personnages restent à droite, comme sur le téléphone). */
  function scene(saison, moment, special, W, u) {
    W = Math.max(390, Math.round(W || 390)); u = u || 's';
    const r = rnd(7 + saison.length * 31 + moment.length * 7), s = SKY[saison + ',' + moment], h = HILL[saison], sombre = moment === 'nuit' || moment === 'crepuscule', k = W / 390;
    let o = '<defs><linearGradient id="bciel' + u + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + s[0] + '"/><stop offset="1" stop-color="' + s[1] + '"/></linearGradient>' +
      '<linearGradient id="bvoile' + u + '" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity=".3"/><stop offset="1" stop-color="#000" stop-opacity="0"/></linearGradient></defs>';
    o += '<rect x="0" y="0" width="' + W + '" height="150" fill="url(#bciel' + u + ')"/>';
    let g = '';  // le groupe de 390 px, calé à droite
    if (moment === 'nuit') g += stars(r, 16) + moon(276, 84, u);
    else if (moment === 'aube') g += stars(r, 6) + sun(52, 104, 13, '#FED7AA', '#FB923C');
    else if (moment === 'crepuscule') g += stars(r, 8) + sun(206, 104, 15, '#FDBA74', '#F97316');
    else { const ete = saison === 'ete', hiv = saison === 'hiver'; g += sun(276, 84, ete ? 12 : 11, ete ? '#FDE68A' : hiv ? '#FEF9C3' : '#FEF08A', ete ? '#FBBF24' : hiv ? '#FDE68A' : '#FACC15'); }
    if (moment === 'jour' || moment === 'aube' || saison === 'hiver') { const c = moment === 'jour' ? '#fff' : moment === 'aube' ? '#FCD9C4' : '#64748B'; g += cloud(120, 74, 1, c, .85) + cloud(34, moment === 'aube' ? 70 : 92, .7, c, .7); }
    o += '<g transform="translate(' + (W - 390) + ' 0)">' + g + '</g>';
    o += '<path transform="scale(' + f(k * 100) / 100 + ' 1)" d="M0 108 C60 90 130 95 190 103 S320 88 390 100 V150 H0 Z" fill="' + h[0] + '"/>';
    o += '<g transform="translate(' + (W - 390) + ' 0)">' + tree(saison, r) + '</g>';
    o += '<path transform="scale(' + f(k * 100) / 100 + ' 1)" d="M0 122 C90 114 200 118 390 113 V150 H0 Z" fill="' + h[1] + '"/>';
    o += '<rect x="0" y="133" width="' + W + '" height="17" fill="' + (saison === 'hiver' ? '#8A94A6' : '#6B7280') + '"/>';
    for (let x = 6 + ((W - 390) % 30); x < W; x += 30) o += '<rect x="' + x + '" y="141" width="14" height="1.6" fill="#F8FAFC" opacity=".8"/>';
    g = '';
    if (special === 'sainte-barbe' || special === 'noel' || special === 'decembre') g += sapin(44, 130);
    if (special === 'recrutement') g += panneau();
    if (special === 'paques') g += oeuf(20, 127, '#F472B6', '#FDE047') + oeuf(62, 125, '#60A5FA', '#fff') + oeuf(140, 128, '#FACC15', '#EF4444') + oeuf(304, 125, '#A78BFA', '#fff') + oeuf(366, 124, '#34D399', '#FDE047');
    if (special === 'pentecote') [[318, 119, 3.4, '#F472B6'], [322, 116, 2.4, '#F9A8D4'], [356, 118, 3.4, '#EC4899'], [360, 115, 2.4, '#F9A8D4'], [24, 124, 3, '#F472B6']].forEach(p => { g += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + p[2] + '" fill="' + p[3] + '"/>'; });
    g += truck(u, saison === 'hiver', sombre);
    if (special === 'nouvel-an') g += bandeau('BONNE ANNÉE');
    if (special === 'sainte-barbe') g += bandeau('SAINTE-BARBE') + fanions(['#DC2626', '#fff']);
    if (special === 'octobre-rose') g += ruban(190, 114, '#EC4899');
    if (special === 'septembre-or') g += ruban(190, 114, '#EAB308');
    if (special === 'movember') g += moustache(250, 125, 1.05) + moustache(190, 115, 1.5);
    if (special === '14-juillet') g += drapeau() + fanions(['#1D4ED8', '#fff', '#DC2626']);
    if (special === 'noel') g += guirlande();
    const tete = special === 'noel' ? 'bonnet' : 'casque';
    g += jsp(92, '#F2C9A0', 'wave', u, special === 'epiphanie' ? 'couronne' : tete) + jsp(114, '#8D5524', 'stand', u, tete);
    if (special === 'epiphanie') g += '<ellipse cx="114" cy="122" rx="7" ry="2.6" fill="#E0A458"/><path d="M109 121.5 L119 122.5 M111 123 L117 121" stroke="#B7791F" stroke-width=".7"/>';
    if (saison === 'ete' && moment === 'jour' && !special) g += jsp(292, '#D9A066', 'lance', u) + '<path d="M312 121 Q326 101 334 87" stroke="#7DD3FC" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-dasharray="4 5" class="b-spray"/><path d="M312 122 Q328 107 340 97" stroke="#BAE6FD" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-dasharray="3 6" class="b-spray" ' + d(-.3) + '/><path d="M264 132 Q277 143 290 124" stroke="#E7E5E4" stroke-width="2" fill="none"/>';
    else if (special === 'musique') g += jsp(292, '#D9A066', 'stand', u) + '<ellipse cx="294" cy="128" rx="4" ry="5" fill="#B45309" transform="rotate(-35 294 128)"/><circle cx="294.6" cy="127.4" r="1.3" fill="#451A03"/><path d="M297 125 L307 114" stroke="#78350F" stroke-width="1.6" stroke-linecap="round"/>' + notes();
    else g += jsp(292, '#D9A066', 'stand', u, tete);
    if (saison === 'hiver') for (let i = 0; i < 22; i++) g += '<circle cx="' + f(r(0, 400)) + '" cy="' + f(r(-20, 130)) + '" r="' + f(r(1, 2.2)) + '" fill="#fff" opacity=".9" class="b-snow" style="animation-duration:' + f(r(7, 12)) + 's;animation-delay:calc(' + (-f(r(0, 9))) + 's - var(--dt,0s))"/>';
    o += '<g transform="translate(' + (W - 390) + ' 0)">' + g + '</g>';
    if (VOILE[moment]) o += '<rect x="0" y="86" width="' + W + '" height="64" fill="' + s[0] + '" opacity="' + VOILE[moment] + '"/>';
    g = lights(moment);
    if (special === 'noel' && sombre) g += guirlande();
    if ((special === 'nouvel-an' || special === '14-juillet') && sombre) { const C = special === '14-juillet' ? ['#60A5FA', '#fff', '#F87171'] : ['#FACC15', '#F472B6', '#fff']; g += feu(64, 76, C, 0, 11) + feu(186, 72, C.slice().reverse(), .8, 13) + feu(304, 70, [C[1], C[0]], 1.6, 10) + feu(126, 88, [C[2]], 2.2, 8); }
    if (special === 'paques') g += cloche();
    if (special === 'pentecote') g += colombe(104, 80, 0) + colombe(182, 70, 1.2);
    o += '<g transform="translate(' + (W - 390) + ' 0)">' + g + '</g>';
    o += '<rect x="0" y="0" width="' + Math.min(W, 260 * k) + '" height="64" fill="url(#bvoile' + u + ')"/>';
    return '<svg class="b-scene" viewBox="0 0 ' + W + ' 150" preserveAspectRatio="xMaxYMax slice" role="img" aria-label="' + libelle(saison, moment, special) + '">' + o + '</svg>';
  }
  const NOMS = { printemps: 'Printemps', ete: 'Été', automne: 'Automne', hiver: 'Hiver' }, MOM = { aube: 'à l\'aube', jour: 'le jour', crepuscule: 'au crépuscule', nuit: 'la nuit' };
  const SPE = { 'nouvel-an': 'Bonne année', epiphanie: 'Épiphanie', paques: 'Pâques', pentecote: 'Pentecôte', recrutement: 'Journée de recrutement', musique: 'Fête de la musique', '14-juillet': '14 juillet', 'septembre-or': 'Septembre en or', 'octobre-rose': 'Octobre rose', movember: 'Movember', 'sainte-barbe': 'Sainte-Barbe', noel: 'Noël', decembre: 'Décembre' };
  function libelle(s, m, sp) { return (sp ? SPE[sp] + '. ' : '') + NOMS[s] + ' ' + MOM[m] + ' : des jeunes sapeurs-pompiers près d\'un camion de pompiers'; }
  // ----- Calendrier
  function paques(y) { const a = y % 19, b = Math.floor(y / 100), c = y % 100, dd = Math.floor(b / 4), e = b % 4, g = Math.floor((8 * b + 13) / 25), h = (19 * a + b - dd - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), j = (h + l - 7 * m + 114) % 31 + 1; return new Date(y, mo - 1, j); }
  const memeJour = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const plus = (dt, n) => { const x = new Date(dt); x.setDate(x.getDate() + n); return x; };
  /** Lever et coucher du soleil (minutes depuis minuit, heure locale du téléphone) : formule de la NOAA simplifiée. */
  function soleil(dt) {
    const rad = Math.PI / 180, j = Math.floor((Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()) - Date.UTC(dt.getFullYear(), 0, 0)) / 864e5);
    const g = 2 * Math.PI / 365 * (j - 1), eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
    const ha = Math.acos(Math.cos(90.833 * rad) / (Math.cos(LAT * rad) * Math.cos(decl)) - Math.tan(LAT * rad) * Math.tan(decl)) / rad;
    const off = -new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(), 12).getTimezoneOffset();
    return { lever: 720 - 4 * (LON + ha) - eq + off, coucher: 720 - 4 * (LON - ha) - eq + off };
  }
  /** Saison, moment et jour spécial pour une date. cours : [{date:'AAAA-MM-JJ', theme}] pour repérer la journée de recrutement du planning. */
  function contexte(dt, cours) {
    dt = dt || new Date();
    const m = dt.getMonth() + 1, j = dt.getDate(), min = dt.getHours() * 60 + dt.getMinutes(), y = dt.getFullYear();
    const saison = m === 12 || m < 3 || (m === 3 && j < 20) ? 'hiver' : m < 6 || (m === 6 && j < 21) ? 'printemps' : m < 9 || (m === 9 && j < 22) ? 'ete' : 'automne';
    const s = soleil(dt), moment = min >= s.lever - 45 && min < s.lever + 30 ? 'aube' : min >= s.lever + 30 && min < s.coucher - 30 ? 'jour' : min >= s.coucher - 30 && min < s.coucher + 45 ? 'crepuscule' : 'nuit';
    const p = paques(y), iso = y + '-' + String(m).padStart(2, '0') + '-' + String(j).padStart(2, '0');
    let sp = '';
    if ((m === 12 && j === 31 && min >= 18 * 60) || (m === 1 && j === 1)) sp = 'nouvel-an';
    else if (m === 1 && j === 6) sp = 'epiphanie';
    else if (memeJour(dt, p) || memeJour(dt, plus(p, 1))) sp = 'paques';
    else if (memeJour(dt, plus(p, 49)) || memeJour(dt, plus(p, 50))) sp = 'pentecote';
    else if ((cours || []).some(c => c && c.date === iso && /recrutement|portes? ouvertes?/i.test(String(c.theme || '')))) sp = 'recrutement';
    else if (m === 6 && j === 21) sp = 'musique';
    else if (m === 7 && j === 14) sp = '14-juillet';
    else if (m === 12 && j === 4) sp = 'sainte-barbe';
    else if (m === 12 && (j === 24 || j === 25)) sp = 'noel';
    else if (m === 9) sp = 'septembre-or';
    else if (m === 10) sp = 'octobre-rose';
    else if (m === 11) sp = 'movember';
    else if (m === 12) sp = 'decembre';
    return { saison: saison, moment: moment, special: sp, lever: s.lever, coucher: s.coucher };
  }
  const T0 = Date.now();
  window.BANDEAU = { ciel: (sa, m) => (SKY[sa + ',' + m] || ['#1E3A5F'])[0], scene: scene, contexte: contexte, paques: paques, soleil: soleil, dt: () => ((Date.now() - T0) / 1000).toFixed(2) + 's' };
})();
