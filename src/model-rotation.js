import { $scene } from '@google/model-viewer/lib/model-viewer-base.js';
import { Box3, Euler, Group, Matrix4, Quaternion, Vector3 } from 'three';

const QUARTER_TURN = Math.PI / 2;
const TURN_DURATION_MS = 420;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const ORIGINAL = Object.freeze([0, 0, 0]);
const axes = {
  X: new Vector3(1, 0, 0),
  Y: new Vector3(0, 1, 0),
  Z: new Vector3(0, 0, 1),
};

function validTurns(value) {
  return Array.isArray(value) && value.length === 3
    && value.every((turn) => Number.isInteger(turn) && turn >= 0 && turn < 4);
}

function orientationFor(turns) {
  const [x, y, z] = turns.map((turn) => turn * QUARTER_TURN);
  return new Quaternion().setFromEuler(new Euler(x, y, z));
}

const storageKey = (modelId) => 'glb-viewer:model-rotation:v1:' + modelId;

export function loadModelRotation(modelId) {
  try {
    const turns = JSON.parse(localStorage.getItem(storageKey(modelId)));
    if (validTurns(turns)) return turns;
  } catch { /* Storage is optional. */ }
  return ORIGINAL;
}

export function saveModelRotation(modelId, turns) {
  try {
    if (turns.every((turn) => turn === 0)) localStorage.removeItem(storageKey(modelId));
    else localStorage.setItem(storageKey(modelId), JSON.stringify(turns));
  } catch { /* Keep the in-session pose when storage is unavailable. */ }
}

// A glTF light can itself parent a mesh. Insert a transform only where the
// hierarchy crosses between a fixed object and geometry that should rotate.
function createRotationMounts(model, bakedShadows) {
  const isFixedNode = (node) => Boolean(node.isLight || node.isCamera || node.parent?.target === node || bakedShadows.has(node));
  const boundaries = [];
  model.traverse((node) => {
    if (node !== model && isFixedNode(node) !== isFixedNode(node.parent)) boundaries.push(node);
  });
  if (!boundaries.length) return [];
  model.updateWorldMatrix(true, true);
  const worldToModel = model.matrixWorld.clone().invert();
  return boundaries.map((node) => {
    const fixed = isFixedNode(node);
    const parent = node.parent;
    const basis = worldToModel.clone().multiply(parent.matrixWorld);
    const mount = new Group();
    mount.matrixAutoUpdate = false;
    parent.add(mount);
    mount.add(node);
    return { mount, fixed, basis, inverseBasis: basis.clone().invert() };
  });
}

export class ModelRotation {
  constructor(viewer, onMotionChange) {
    this.scene = viewer[$scene];
    this.model = this.scene.model;
    this.origin = this.model.position.clone();
    this.originalOrientation = this.model.quaternion.clone();
    this.center = new Vector3().copy(viewer.getBoundingBoxCenter());
    const size = new Vector3().copy(viewer.getDimensions());
    this.localBounds = new Box3().setFromCenterAndSize(new Vector3(), size);
    this.shadowDiameter = size.length();
    this.pivotOffset = this.center.clone().sub(this.origin);
    this.rotatedOffset = new Vector3();
    this.poseMatrix = new Matrix4();
    this.inversePoseMatrix = new Matrix4();
    this.rotation = new Quaternion();
    this.turns = ORIGINAL;
    this.mounts = null;
    this.onMotionChange = onMotionChange;
    this.queue = [];
    this.frame = null;
  }

  get isOriginal() {
    return this.turns.every((turn) => turn === 0);
  }

  get isAnimating() {
    return this.frame !== null;
  }

  turn(axis) {
    // Compose clicks against the requested endpoint, even while its preview is in flight.
    const next = new Quaternion().setFromAxisAngle(axes[axis], QUARTER_TURN).multiply(orientationFor(this.turns));
    const { x, y, z } = new Euler().setFromQuaternion(next);
    this.turns = [x, y, z].map((angle) => (Math.round(angle / QUARTER_TURN) + 4) % 4);
    this.#moveToTarget(axis);
  }

  reset() {
    this.#clearQueue();
    this.turns = ORIGINAL;
    this.#moveToTarget('reset');
  }

  set(turns = ORIGINAL) {
    if (!validTurns(turns) || (!this.isAnimating && turns.every((turn, index) => turn === this.turns[index]))) return;
    this.turns = turns;
    this.#moveToTarget(null);
  }

  finish() {
    if (this.isAnimating) this.set(this.turns);
  }

  #clearQueue() {
    if (this.isAnimating) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.queue.length = 0;
  }

  #moveToTarget(control) {
    const target = orientationFor(this.turns);
    if (!control || reducedMotion.matches || (!this.isAnimating && this.rotation.angleTo(target) < 1e-7)) {
      this.#clearQueue();
      this.#renderPose(target);
      this.onMotionChange?.(null);
      return;
    }
    this.queue.push({ control, target });
    if (!this.isAnimating) this.#playNext();
  }

  #playNext() {
    const { control, target } = this.queue.shift();
    const start = this.rotation.clone();
    const duration = Math.max(120, Math.min(560, TURN_DURATION_MS * start.angleTo(target) / QUARTER_TURN));
    let firstFrame = true;
    let startedAt;
    const tick = (time) => {
      if (reducedMotion.matches) return this.finish();
      startedAt ??= time;
      const progress = Math.min(1, (time - startedAt) / duration);
      const eased = progress * progress * (3 - 2 * progress);
      const pose = progress === 1 ? target : this.rotation.slerpQuaternions(start, target, eased);
      this.#renderPose(pose, progress < 1 || this.queue.length > 0, firstFrame);
      firstFrame = false;
      if (progress < 1) this.frame = requestAnimationFrame(tick);
      else if (this.queue.length) this.#playNext();
      else {
        this.frame = null;
        this.onMotionChange?.(null);
      }
    };
    this.frame = requestAnimationFrame(tick);
    this.onMotionChange?.(control);
  }

  #renderPose(pose, moving = false, firstFrame = false) {
    if (!this.mounts) {
      this.mounts = createRotationMounts(this.model, this.scene.bakedShadows);
      this.originalMatrixInverse = this.model.matrix.clone().invert();
    }
    this.rotation.copy(pose);
    // Rotate the authored root about the geometry center, including off-origin GLBs.
    this.rotatedOffset.copy(this.pivotOffset).applyQuaternion(this.rotation);
    this.model.position.copy(this.pivotOffset).sub(this.rotatedOffset).add(this.origin);
    this.model.quaternion.copy(this.rotation).multiply(this.originalOrientation);
    if (this.mounts.length) {
      this.model.updateMatrix();
      this.poseMatrix.multiplyMatrices(this.originalMatrixInverse, this.model.matrix);
      this.inversePoseMatrix.copy(this.poseMatrix).invert();
      for (const { mount, fixed, basis, inverseBasis } of this.mounts) {
        // Express the pose (or its inverse) in the authored parent's coordinates.
        mount.matrix.copy(inverseBasis).multiply(fixed ? this.inversePoseMatrix : this.poseMatrix).multiply(basis);
        mount.matrixWorldNeedsUpdate = true;
      }
    }
    this.model.updateWorldMatrix(true, !moving);
    const { boundingBox, size, shadow } = this.scene;
    if (firstFrame && shadow) {
      // Fit the shadow map to the entire arc once to avoid reallocating GPU targets on each frame.
      size.setScalar(this.shadowDiameter);
      boundingBox.setFromCenterAndSize(this.center, size);
      this.scene.updateShadow();
    }
    // Rotate all eight original corners. At intermediate angles the three extents are not a permutation.
    boundingBox.copy(this.localBounds).applyMatrix4(this.poseMatrix.makeRotationFromQuaternion(pose)).translate(this.center);
    boundingBox.getSize(size);
    if (moving && shadow) {
      const axis = this.scene.element.arPlacement === 'wall' ? 'z' : 'y';
      shadow.position[axis] = boundingBox.min[axis];
      this.scene.queueShadowRender();
    } else if (!moving) this.scene.updateShadow();
    this.scene.queueRender();
  }
}
