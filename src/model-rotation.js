import { $scene } from '@google/model-viewer/lib/model-viewer-base.js';
import { Euler, Group, Quaternion, Vector3 } from 'three';

const QUARTER_TURN = Math.PI / 2;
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
  constructor(viewer) {
    this.scene = viewer[$scene];
    this.model = this.scene.model;
    this.origin = this.model.position.clone();
    this.originalOrientation = this.model.quaternion.clone();
    this.center = new Vector3().copy(viewer.getBoundingBoxCenter());
    this.originalSize = new Vector3().copy(viewer.getDimensions());
    this.pivotOffset = this.center.clone().sub(this.origin);
    this.rotation = new Quaternion();
    this.turns = ORIGINAL;
    this.mounts = null;
  }

  get isOriginal() {
    return this.turns.every((turn) => turn === 0);
  }

  turn(axis) {
    // Pre-multiplication keeps the three buttons on fixed scene axes after mixed turns.
    const next = new Quaternion().setFromAxisAngle(axes[axis], QUARTER_TURN).multiply(this.rotation);
    const { x, y, z } = new Euler().setFromQuaternion(next);
    this.set([x, y, z].map((angle) => (Math.round(angle / QUARTER_TURN) + 4) % 4));
  }

  set(turns = ORIGINAL) {
    if (!validTurns(turns) || turns.every((turn, index) => turn === this.turns[index])) return;
    this.turns = turns;
    if (!this.mounts) {
      this.mounts = createRotationMounts(this.model, this.scene.bakedShadows);
      this.originalMatrixInverse = this.model.matrix.clone().invert();
    }
    const [x, y, z] = turns.map((turn) => turn * QUARTER_TURN);
    this.rotation.setFromEuler(new Euler(x, y, z));
    // Rotate the authored root about the geometry center, including off-origin GLBs.
    const rotatedOffset = this.pivotOffset.clone().applyQuaternion(this.rotation);
    this.model.position.copy(this.pivotOffset).sub(rotatedOffset).add(this.origin);
    this.model.quaternion.copy(this.rotation).multiply(this.originalOrientation);
    if (this.mounts.length) {
      this.model.updateMatrix();
      const pose = this.originalMatrixInverse.clone().multiply(this.model.matrix);
      const inversePose = pose.clone().invert();
      for (const { mount, fixed, basis, inverseBasis } of this.mounts) {
        // Express the pose (or its inverse) in the authored parent's coordinates.
        mount.matrix.copy(inverseBasis).multiply(fixed ? inversePose : pose).multiply(basis);
        mount.matrixWorldNeedsUpdate = true;
      }
    }
    this.model.updateWorldMatrix(true, true);
    // Quarter turns permute the original bounds exactly. Rescanning vertices
    // would reclassify transparent ground shadows in the model's new pose.
    const size = this.scene.size.copy(this.originalSize).applyQuaternion(this.rotation);
    size.set(Math.abs(size.x), Math.abs(size.y), Math.abs(size.z));
    this.scene.boundingBox.setFromCenterAndSize(this.center, size);
    this.scene.updateShadow();
    this.scene.queueRender();
  }
}
