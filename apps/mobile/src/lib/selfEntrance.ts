/**
 * The entry animation of a part that appears by itself, or undefined if the part appears at once.
 * Reanimated hides a new view until its entry animation starts. A slowed Android screen can lose
 * that start, and the part then stays invisible.
 */
export function selfEntrance<Entrance>(platform: string, entrance: Entrance): Entrance | undefined {
  return platform === "android" ? undefined : entrance;
}
