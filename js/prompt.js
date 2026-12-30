export const LIMIT = 20000;
export const bytes = text => new TextEncoder().encode(text).length;

export const STAGES = {
  creation: {seconds: 12, text: 'Generate ONLY scenes 01–04 (0–12 seconds): blank canvas, sketch, colour application and craft macro. The uploaded finished artwork is a reference, NOT the starting frame. Begin blank, develop the exact composition, and finish on a nearly completed detail. No branding, no interior, no final title. Original instrumental music and subtle studio sounds only; no vocals or existing songs.'},
  interior: {seconds: 6, text: 'Generate ONLY scene 06 as a six-second continuous luxury interior reveal. Start with the completed artwork in close view and elegantly pull back to show it installed in a complementary room. The provided image is the sole product reference; preserve the complete artwork, proportions, identity and palette. No creation process, no branding, no text. Original restrained instrumental music only; no vocals or existing songs.'},
};

// Shared direction plus only the scenes this clip needs.
export function clipPrompt(master, stage) {
  const scenes = stage === 'creation' ? [1, 2, 3, 4] : [6], out = [];
  let section = 0, scene = 0;
  for (const line of master.split(/\r?\n/)) {
    let m = line.trim().match(/^(\d+)\.\s+[A-Z][A-Z ]{4,}$/);
    if (m && +m[1] >= 1 && +m[1] <= 13) { section = +m[1]; scene = 0; }
    m = line.trim().match(/^SCENE\s+0([1-7])\b/);
    if (m) scene = +m[1];
    if (section === 13 || (section === 6 && scene && !scenes.includes(scene))) continue;
    out.push(line);
  }
  const prompt = `${out.join('\n')}\n\nCLIP-SPECIFIC EXECUTION (overrides all conflicting duration, scene and delivery instructions above):\n${STAGES[stage].text}`;
  if (bytes(prompt) > LIMIT) throw new Error(`The ${stage} request is over the ${LIMIT.toLocaleString()}-byte limit. Shorten the master prompt.`);
  return prompt;
}
