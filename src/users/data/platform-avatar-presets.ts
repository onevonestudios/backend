/** Static preset avatars; assets live under frontend `public/avatars/presets/`. */
export interface PlatformAvatarPresetDef {
  id: string;
  /** Path on the frontend origin, e.g. `/avatars/presets/foo.svg` */
  path: string;
  label: string;
  category: string;
}

export const PLATFORM_AVATAR_PRESETS: readonly PlatformAvatarPresetDef[] = [
  // Retro Gaming
  { id: 'retro-controller', path: '/avatars/presets/retro-controller.svg', label: 'Retro Controller', category: 'Retro Gaming' },
  { id: 'arcade-invader', path: '/avatars/presets/arcade-invader.svg', label: 'Arcade Invader', category: 'Retro Gaming' },
  { id: 'game-boy', path: '/avatars/presets/game-boy.svg', label: 'Classic Handheld', category: 'Retro Gaming' },
  { id: 'space-fighter', path: '/avatars/presets/space-fighter.svg', label: 'Space Fighter', category: 'Retro Gaming' },

  // RPG & Fantasy
  { id: 'd20-dice', path: '/avatars/presets/d20-dice.svg', label: 'D20 Dice', category: 'RPG & Fantasy' },
  { id: 'pixel-sword', path: '/avatars/presets/pixel-sword.svg', label: 'Pixel Sword', category: 'RPG & Fantasy' },
  { id: 'mana-potion', path: '/avatars/presets/mana-potion.svg', label: 'Mana Potion', category: 'RPG & Fantasy' },
  { id: 'wizard-hat', path: '/avatars/presets/wizard-hat.svg', label: 'Wizard Hat', category: 'RPG & Fantasy' },
  { id: 'dragon-egg', path: '/avatars/presets/dragon-egg.svg', label: 'Dragon Egg', category: 'RPG & Fantasy' },

  // Cyberpunk & Sci-Fi
  { id: 'vr-headset', path: '/avatars/presets/vr-headset.svg', label: 'VR Headset', category: 'Cyberpunk & Sci-Fi' },
  { id: 'cpu-chip', path: '/avatars/presets/cpu-chip.svg', label: 'Neural Chip', category: 'Cyberpunk & Sci-Fi' },
  { id: 'mech-eye', path: '/avatars/presets/mech-eye.svg', label: 'Mech Eye', category: 'Cyberpunk & Sci-Fi' },
  { id: 'cyber-skull', path: '/avatars/presets/cyber-skull.svg', label: 'Neon Skull', category: 'Cyberpunk & Sci-Fi' },
  { id: 'hacker-terminal', path: '/avatars/presets/hacker-terminal.svg', label: 'Hacker Terminal', category: 'Cyberpunk & Sci-Fi' },
  { id: 'laser-blaster', path: '/avatars/presets/laser-blaster.svg', label: 'Laser Blaster', category: 'Cyberpunk & Sci-Fi' },

  // Esports & Action
  { id: 'shuriken', path: '/avatars/presets/shuriken.svg', label: 'Ninja Star', category: 'Esports & Action' },
  { id: 'glitch-ghost', path: '/avatars/presets/glitch-ghost.svg', label: 'Glitch Ghost', category: 'Esports & Action' },
  { id: 'power-crystal', path: '/avatars/presets/power-crystal.svg', label: 'Power Crystal', category: 'Esports & Action' },
  { id: 'esports-trophy', path: '/avatars/presets/esports-trophy.svg', label: 'Champions Cup', category: 'Esports & Action' },
  { id: 'steampunk-gear', path: '/avatars/presets/steampunk-gear.svg', label: 'Brass Gear', category: 'Esports & Action' },
] as const;
