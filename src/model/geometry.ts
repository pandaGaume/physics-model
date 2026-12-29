/**
 * Checks the spatial and mechanical constraints attached to physical graph declarations.
 * At design time it reconciles frames, domains, interface sides, body inertia and support media.
 * The measure check also protects shared area and volume attributes on temporary links.
 */

import type { IAtt, INode, IProperty } from "@cyanmycelium/graph-core/graph";
import { ModelError, resolveResource, type IPhysicsModel } from "./contracts.js";
import type { IFrameTransform, IGeometry, IPose3, ISupport } from "./values.js";

const tolerance = 1e-12;

function vector(value: unknown, length: number): value is number[] {
    return Array.isArray(value) && value.length === length && value.every(Number.isFinite);
}

function unit(value: unknown, length: number): value is number[] {
    return vector(value, length) && Math.abs(Math.hypot(...value) - 1) <= tolerance;
}

function positive(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function frameParent(model: IPhysicsModel, id: string): string | undefined {
    return model.outgoing(id, "physics.frameParent")[0]?.ofin?.id;
}

function checkFrame(model: IPhysicsModel, id: string): void {
    const n = model.getProperty<number>(id, "physics.ReferenceFrame.dimension")!;
    const { translation, basis } = model.getProperty<IFrameTransform>(id, "physics.ReferenceFrame.transform")!;
    const parent = frameParent(model, id);
    if (!vector(translation, n) || !vector(basis, n * n)) {
        throw new ModelError("INVALID_TRANSFORM", id, "Expected an N-vector translation and an N by N basis");
    }
    if (!parent) {
        if (translation.some(x => x !== 0) || basis.some((x, i) => Math.abs(x - (i % (n + 1) === 0 ? 1 : 0)) > tolerance)) {
            throw new ModelError("INVALID_TRANSFORM", id, "A root frame must have the identity transform");
        }
        return;
    }
    if (model.getProperty(parent, "physics.ReferenceFrame.dimension") !== n) {
        throw new ModelError("INVALID_DIMENSION", id, "A frame and its parent must have the same dimension");
    }
    for (let i = 0; i < n; i++) {
        for (let j = 0; j <= i; j++) {
            let dot = 0;
            for (let k = 0; k < n; k++) dot += basis[i * n + k] * basis[j * n + k];
            if (!(Math.abs(dot - (i === j ? 1 : 0)) <= tolerance)) {
                throw new ModelError("INVALID_TRANSFORM", id, "Frame basis must be orthonormal");
            }
        }
    }
}

// Frame links are acyclic and dimension-checked before comparing interface normals.
// A direction follows each local-to-parent basis without its translation.
function worldNormal(model: IPhysicsModel, frame: string | undefined, normal: readonly number[]): readonly number[] {
    while (frame) {
        const { basis } = model.getProperty<IFrameTransform>(frame, "physics.ReferenceFrame.transform")!;
        normal = [0, 3, 6].map(i => basis[i] * normal[0] + basis[i + 1] * normal[1] + basis[i + 2] * normal[2]);
        frame = frameParent(model, frame);
    }
    return normal;
}

function checkShape(model: IPhysicsModel, id: string, shape: IGeometry, n: number, m: number): void {
    switch (shape.kind) {
        case "point":
            if (n === 0 && vector(shape.position, m)) return;
            break;
        case "plane":
            if (n === 2 && m === 3 && vector(shape.point, 3) && unit(shape.normal, 3) &&
                (shape.area === undefined || positive(shape.area))) return;
            break;
        case "box": {
            const { min, max } = shape;
            if (vector(min, m) && vector(max, m) && min.every((x, i) => x <= max[i]) &&
                min.filter((x, i) => x < max[i]).length === n) return;
            break;
        }
        case "sphere":
            if ((n === 2 || n === 3) && m === 3 && vector(shape.center, 3) && positive(shape.radius)) return;
            break;
        case "asset":
        case "topology":
            resolveResource(model, id, shape.resource);
            return;
    }
    throw new ModelError("INVALID_GEOMETRY", id, "Invalid geometry or incompatible domain dimensions");
}

function checkInterface(model: IPhysicsModel, id: string, shape: IGeometry, frame: string | undefined, m: number): void {
    const diffuse = model.getProperty(id, "physics.Interface.boundaryKind") === "diffuse";
    if (diffuse && !positive(model.getProperty(id, "physics.Interface.thickness"))) {
        throw new ModelError("INVALID_INTERFACE", id, "A diffuse interface needs a positive thickness");
    }
    const participants = model.outgoing(id, "physics.interfaceParticipant");
    if (new Set(participants.map(link => link.ofin)).size < 2) {
        throw new ModelError("INVALID_INTERFACE", id, "Expected two distinct media");
    }
    const sides = new Set(participants.map(link => model.getProperty(link.id, "physics.interfaceParticipant.side")));
    const normal = model.getProperty(id, "physics.Interface.normal");
    if (!diffuse && (sides.has("mixed") ||
        ((normal !== undefined || shape.kind === "plane") && (!sides.has("minus") || !sides.has("plus"))))) {
        throw new ModelError("INVALID_INTERFACE", id, "A sharp oriented interface separates minus and plus sides");
    }
    if (normal === undefined) return;
    if (m !== 3 || !unit(normal, 3)) {
        throw new ModelError("INVALID_NORMAL", id, "Expected a unit normal in three dimensions");
    }
    if (shape.kind === "plane") {
        const local = shape.normal;
        const world = model.getProperty(id, "physics.Interface.normalFrame") === "world";
        const expected = world ? worldNormal(model, frame, local) : local;
        if (normal.some((x, i) => Math.abs(x - expected[i]) > tolerance)) {
            throw new ModelError("INVALID_NORMAL", id, "Plane and interface normals disagree in a common frame");
        }
    }
}

function checkDomain(model: IPhysicsModel, id: string): void {
    const n = model.getProperty<number>(id, "physics.PhysicalDomain.dimension")!;
    const m = model.getProperty<number>(id, "physics.PhysicalDomain.embeddingDimension")!;
    const frame = model.outgoing(id, "physics.domainFrame")[0]?.ofin?.id;
    if (n > m || (frame && model.getProperty(frame, "physics.ReferenceFrame.dimension") !== m)) {
        throw new ModelError("INVALID_DIMENSION", id, "Inconsistent domain, embedding or frame dimensions");
    }
    const shape = model.getProperty<IGeometry>(id, "physics.PhysicalDomain.geometry")!;
    checkShape(model, id, shape, n, m);
    if (model.isA(id, "physics.Interface")) checkInterface(model, id, shape, frame, m);
}

function checkPose(id: string, pose: IPose3): void {
    if (!vector(pose.position, 3) || !unit(pose.orientation, 4)) {
        throw new ModelError("INVALID_POSE", id, "Expected a 3D position and a unit quaternion [x,y,z,w]");
    }
}

// A symmetric matrix is positive definite exactly when its LDLᵀ pivots are positive.
function validInertia(value: unknown): boolean {
    if (!vector(value, 9)) return false;
    const [a, b, c, d, e, f, g, h, i] = value;
    if (b !== d || c !== g || f !== h || a <= 0) return false;
    const second = e - (b / a) * b;
    if (!positive(second)) return false;
    const cross = f - (b / a) * c;
    return positive(i - (c / a) * c - (cross / second) * cross);
}

function checkRigidBody(model: IPhysicsModel, id: string): void {
    checkPose(id, model.getProperty<IPose3>(id, "physics.RigidBody.initialPose")!);
    if (!validInertia(model.getProperty(id, "physics.RigidBody.inertiaBody"))) {
        throw new ModelError("INVALID_INERTIA", id, "Expected a symmetric positive definite 3 by 3 inertia matrix");
    }
    const supports = model.getProperty<readonly ISupport[]>(id, "physics.RigidBody.supports") ?? [];
    const media = new Set(model.outgoing(id, "physics.bodyMedium").map(link => link.ofin!.id));
    const seen = new Set<string>();
    for (const support of supports) {
        if (typeof support?.id !== "string" || !support.id.trim() || seen.has(support.id) ||
            !vector(support.centerBody, 3) || !positive(support.patchArea) ||
            !(support.kind === "point" && (support.radius === undefined || support.radius === 0) ||
              support.kind === "sphere" && positive(support.radius))) {
            throw new ModelError("INVALID_SUPPORT", id, "Expected distinct point or sphere supports with positive patch areas");
        }
        seen.add(support.id);
        if (support.mediumId !== undefined && (typeof support.mediumId !== "string" || !media.has(support.mediumId))) {
            throw new ModelError("INVALID_MEDIUM", id, "Support refers to a medium outside the body");
        }
    }
}

/** Resolve the unit m^N of shared measures after every domain dimension has been bound. */
export function checkMeasureAliases(
    model: IPhysicsModel, fields: ReadonlyMap<INode, ReadonlyMap<IAtt, IProperty | undefined>>,
): void {
    const measure = "physics.PhysicalDomain.measure";
    // Static units have already been compared. A unitless scalar has exponent zero.
    const exponent = (node: INode, att: IAtt) => att.id === measure
        ? model.getProperty<number>(node.id, "physics.PhysicalDomain.dimension") : 0;
    for (const [node, values] of fields) {
        for (const [att, property] of values) {
            if (!property || (att.id !== measure && property.att.id !== measure)) continue;
            if (exponent(node, att) !== exponent(property.owner, property.att)) {
                throw new ModelError("INVALID_ALIAS", node.id, "Inconsistent dimensions for shared measure " + property.id);
            }
        }
    }
}

/** Check geometry and mechanical data only on the physical declarations carrying them. */
export function checkGeometry(model: IPhysicsModel): void {
    for (const frame of model.instances("physics.ReferenceFrame")) checkFrame(model, frame.id);
    for (const { id } of model.instances("physics.PhysicalDomain")) checkDomain(model, id);
    for (const body of model.instances("physics.RigidBody")) checkRigidBody(model, body.id);
    for (const type of ["physics.bodyPart", "physics.bodyMedium"]) {
        for (const link of model.instances(type)) {
            const pose = model.getProperty<IPose3>(link.id, type + ".localPose");
            if (pose !== undefined) checkPose(link.id, pose);
        }
    }
}
