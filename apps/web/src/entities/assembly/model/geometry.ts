import { BoxGeometry, BufferAttribute, CylinderGeometry, Matrix4, Box3, BufferGeometry, Quaternion, type Sphere, Vector3 } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

import type { MeshData, SketchPart } from '@repo/types';

import { describeLook, sketchLook, type Look } from './look.ts';
import { meshKey, prepareMesh } from './mesh.ts';

import type { AssemblyView } from './drive.ts';

function sketchGeometry({ shapes }: SketchPart) {

    const pieces = shapes.map((shape) => {

        if (shape.type === 'box') return new BoxGeometry(...shape.size).translate(...shape.center);

        const start = new Vector3(...shape.from);

        const end = new Vector3(...shape.to);

        const delta = end.clone().sub(start);

        const center = start.lerp(end, 0.5);

        return new CylinderGeometry(shape.radius, shape.radius, delta.length(), 24)
            .applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), delta.normalize()))
            .translate(center.x, center.y, center.z);
    });

    const merged = mergeGeometries(pieces);

    for (const piece of pieces) piece.dispose();

    return merged.scale(0.001, 0.001, 0.001);
}

interface Shape {
    geometry: BufferGeometry;
    /** The part's outlines as line segments. */
    edges: BufferGeometry;
    /** One geometry per part over the same buffers, so a geometry still belongs to a single part. */
    copies: Map<string, BufferGeometry>;
}

/** Shapes by content. Equal parts share one, and a new version of a design keeps those that did not change. */
export type ShapeCache = Map<string, Shape>;

/** Frees every shape that `prepared` does not use, or all of them without one. */
export function pruneShapes(shapes: ShapeCache, prepared?: { parts: PreparedPart[] }) {

    const used = new Set(prepared?.parts.map((part) => part.edges));

    for (const [key, { geometry, edges, copies }] of shapes) {

        if (used.has(edges)) continue;

        for (const copy of copies.values()) copy.dispose();
        geometry.dispose();
        edges.dispose();
        shapes.delete(key);
    }
}

function flatten({ vertices, triangles }: MeshData) {

    const positions = new Float32Array(vertices.length * 3);

    const index = new Uint32Array(triangles.length * 3);

    for (let i = 0; i < vertices.length; i++) {

        const { x, y, z } = vertices[i];

        positions[i * 3] = x;
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = z;
    }

    for (let i = 0; i < triangles.length; i++) index.set(triangles[i], i * 3);

    return { positions, index };
}

function flattenSketch(part: SketchPart) {

    const merged = sketchGeometry(part);

    const flat = { positions: new Float32Array(merged.getAttribute('position').array), index: new Uint32Array(merged.getIndex()?.array ?? []) };

    merged.dispose();

    return flat;
}

/** Faces and outlines of one mesh, with everything that the surfaces need. Points are in metres and shared inside a CAD face only. */
export function createShape(positions: Float32Array, index: Uint32Array): Shape {

    const { normals, surface, edges: lines } = prepareMesh(positions, index);

    const geometry = new BufferGeometry();

    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    geometry.setAttribute('surface', new BufferAttribute(surface, 4));
    geometry.setIndex(new BufferAttribute(positions.length / 3 > 65535 ? index : new Uint16Array(index), 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const edges = new BufferGeometry();

    edges.setAttribute('position', new BufferAttribute(lines, 3));
    // The part's size, repeated per vertex: the line shader fades the outlines of tiny parts.
    edges.setAttribute('reach', new BufferAttribute(new Float32Array(lines.length / 3).fill(geometry.boundingSphere?.radius ?? 0), 1));
    edges.boundingSphere = geometry.boundingSphere;

    return { geometry, edges, copies: new Map() };
}

/** The shape's geometry for one part. The buffers live on the graphics card once. */
function geometryFor({ geometry, copies }: Shape, id: string) {

    let copy = copies.get(id);

    if (!copy) {

        copy = new BufferGeometry();

        for (const [name, attribute] of Object.entries(geometry.attributes)) copy.setAttribute(name, attribute);
        copy.setIndex(geometry.getIndex());
        copy.boundingBox = geometry.boundingBox;
        copy.boundingSphere = geometry.boundingSphere;
        copies.set(id, copy);
    }

    return copy;
}

export interface PreparedPart {
    id: string;
    geometry: BufferGeometry;
    /** The part's outlines as line segments. */
    edges: BufferGeometry;
    look: Look;
    color: string;
    transform: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number; w: number } };
    sphere?: Sphere;
}

// Keep the source in metres. Only the displayed copy is fitted to the preview grid.
export function prepareModel(model: AssemblyView, shapes: ShapeCache = new Map()) {

    const bounds = new Box3();

    const parts = model.parts.map((part, index): PreparedPart => {

        const { id } = part;

        const sketch = 'shapes' in part;

        const transform = sketch ? { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } } : part.transform;

        const flat = sketch ? flattenSketch(part) : flatten(part.mesh);

        const key = meshKey(flat.positions, flat.index);

        const shape = shapes.get(key) ?? createShape(flat.positions, flat.index);

        shapes.set(key, shape);

        const geometry = geometryFor(shape, id);

        const { rotation, position } = transform;

        const matrix = new Matrix4().makeRotationFromQuaternion(new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w)).setPosition(position.x, position.y, position.z);

        if (geometry.boundingBox) bounds.union(geometry.boundingBox.clone().applyMatrix4(matrix));

        const sphere = geometry.boundingSphere?.clone().applyMatrix4(matrix);

        const look = sketch ? sketchLook(index) : describeLook(part.material, index);

        return { id, geometry, edges: shape.edges, look, color: look.color, transform, sphere };
    });

    const center = bounds.getCenter(new Vector3());

    center.y = bounds.min.y;

    const scale = 7 / Math.max(bounds.getSize(new Vector3()).length(), 1e-9);

    for (const { sphere } of parts) {

        if (!sphere) continue;
        sphere.center.sub(center).multiplyScalar(scale);
        sphere.radius *= scale;
    }

    return { parts, scale, offset: center.multiplyScalar(-scale), center: new Vector3(0, (bounds.getSize(new Vector3()).y * scale) / 2, 0) };
}
