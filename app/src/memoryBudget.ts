import { commands, type MemoryBudget } from "./commands";

// the sizes Immage's page-side caches may use, from the computer's memory and
// the Memory level (Preferences); the numbers come from the Rust layer, so
// the render caches, the viewer's frames and the thumbnails share one budget.
// until the first answer, the Default level's sizes
let budget: MemoryBudget | null = null;

export function refreshMemoryBudget(): Promise<MemoryBudget | null> {
  return commands.memoryBudget().then((b) => (budget = b)).catch(() => budget);
}
export const loadFrameCacheMb = () => budget?.frameCacheMb ?? 256;
export const loadThumbMemoryMb = () => budget?.thumbMemoryMb ?? 512;
export const currentMemoryBudget = () => budget;
