import { openRecipe, build } from './engine.mjs';

// Both the SHA-256 of the recipe and the SHA-256 of the finished archive
// are compiled into this worker by the offline build, outside the recipe.
self.onmessage = async ({ data }) => {
  try {
    const packed = Uint8Array.from(atob(data.packed), c => c.charCodeAt(0));
    const recipe = await openRecipe(packed, RELEASE);
    const { archive, digest, files, sounds } = await build(data.inputs, recipe, (value, label) =>
      self.postMessage({ value, label }),
    );
    if (digest !== RELEASE.archive) throw Error('Archive mismatch');
    self.postMessage({ archive, files, sounds }, [archive.buffer, sounds.buffer]);
  } catch {
    // Never pass user-supplied data or local paths to the page.
    self.postMessage({ error: true });
  } finally {
    self.close();
  }
};
