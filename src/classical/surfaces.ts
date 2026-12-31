/**
 * Resolves the selected system's contact templates, target media and spatial frames at binding.
 * Gravity samples use support coordinates while vector components follow their own declared frame.
 */

import { ModelError, type IPhysicsModel } from "../model/contracts.js";
import type { IFrameTransform, IGeometry, ITransferParameters, Vec3 } from "../model/values.js";
import type { Compaction } from "./fields.js";
import { sampleField } from "./sampling.js";
import type { World } from "./snapshot.js";

/** Geometric budget shared by direct contacts and templates. */
export interface Plane {
    readonly id: string;
    readonly point: Vec3;
    readonly normal: Vec3;
    readonly area?: number;
}

/** One enabled template. Its world-space normal points away from the contacted medium. */
export interface Surface extends Plane {
    readonly targetId: string;
    readonly transferIds: readonly string[];
    readonly penalty: Extract<ITransferParameters, { kind: "contactPenalty" }>;
    readonly compaction?: Compaction;
    readonly settlementId?: string;
}

// Compose each local-to-parent transform once. The columns are orthonormal world-space axes.
function bindFrame(model: IPhysicsModel, frameId?: string) {
    let origin: Vec3 = [0, 0, 0], x: Vec3 = [1, 0, 0], y: Vec3 = [0, 1, 0], z: Vec3 = [0, 0, 1];
    while (frameId) {
        const { basis: b, translation: t } = model.getProperty<IFrameTransform>(frameId, "physics.ReferenceFrame.transform")!;
        if (b.length !== 9) throw new ModelError("INVALID_DIMENSION", frameId, "Mechanics requires a 3D frame");
        const apply = (v: Vec3): Vec3 => [
            b[0] * v[0] + b[1] * v[1] + b[2] * v[2],
            b[3] * v[0] + b[4] * v[1] + b[5] * v[2],
            b[6] * v[0] + b[7] * v[1] + b[8] * v[2],
        ];
        const p = apply(origin);
        origin = [p[0] + t[0], p[1] + t[1], p[2] + t[2]];
        if (!origin.every(Number.isFinite)) {
            throw new ModelError("INVALID_TRANSFORM", frameId, "Frame composition overflowed");
        }
        x = apply(x);
        y = apply(y);
        z = apply(z);
        frameId = model.outgoing(frameId, "physics.frameParent")[0]?.ofin?.id;
    }
    const vector = (v: readonly number[]): Vec3 => [
        x[0] * v[0] + y[0] * v[1] + z[0] * v[2],
        x[1] * v[0] + y[1] * v[1] + z[1] * v[2],
        x[2] * v[0] + y[2] * v[1] + z[2] * v[2],
    ];
    function point(v: Vec3): Vec3 {
        const p = vector(v);
        return [origin[0] + p[0], origin[1] + p[1], origin[2] + p[2]];
    }
    function local(p: Vec3): Vec3 {
        const a = p[0] - origin[0], b = p[1] - origin[1], c = p[2] - origin[2];
        return [
            x[0] * a + x[1] * b + x[2] * c,
            y[0] * a + y[1] * b + y[2] * c,
            z[0] * a + z[1] * b + z[2] * c,
        ];
    }
    return { point, vector, local };
}

function supportFrame(model: IPhysicsModel, fieldId: string): string | undefined {
    if (!model.resolve(fieldId)) return undefined;
    const domain = model.outgoing(fieldId, "physics.fieldOn")[0]?.ofin?.id;
    return domain ? model.outgoing(domain, "physics.domainFrame")[0]?.ofin?.id : undefined;
}

/** Sampling positions belong to the support, independent of the frame of the field's components. */
export function fieldFrame(world: World, fieldId: string) {
    if (!world.fields.has(fieldId)) throw new ModelError("UNKNOWN_FIELD", fieldId, "Field outside the selected system");
    return bindFrame(world.design, supportFrame(world.design, fieldId));
}

/** Convert a world position to coordinates on the sampling support. */
export function fieldCoordinates(world: World, fieldId: string): (position: Vec3) => Vec3 {
    return fieldFrame(world, fieldId).local;
}

/** Prebind a prescribed SI acceleration. A uniform field needs no per-step transform or graph lookup. */
export function bindGravity(world: World, systemId: string): (position: Vec3) => Vec3 {
    const { design } = world;
    const id = world.roles.get(systemId)?.get("gravity");
    const field = id ? world.fields.get(id) : undefined;
    if (!field) throw new ModelError("UNKNOWN_FIELD", systemId, "Expected a gravity field in the selected system");
    const support = supportFrame(design, field.id);
    const components = design.resolve(field.id) ? design.outgoing(field.id, "physics.fieldFrame")[0]?.ofin?.id : undefined;
    const { vector } = bindFrame(design, components ?? support);
    if (field.sampling.kind === "uniform") {
        const gravity = Object.freeze(vector(field.value as Vec3));
        return () => gravity;
    }
    const local = fieldCoordinates(world, field.id);
    const axes = field.sampling.counts.length;
    return position => {
        const p = local(position);
        return vector(sampleField(field, field.value, axes === 3 ? p : p.slice(0, axes)) as readonly number[]);
    };
}

function target(world: World, surface: string) {
    const { design } = world;
    const candidates = design.outgoing(surface, "physics.interfaceParticipant").filter(link => {
        const id = link.ofin!.id;
        return world.members.has(id) && (design.isA(id, "physics.GranularMedium") || design.isA(id, "physics.SolidMedium"));
    });
    if (candidates.length !== 1) {
        throw new ModelError("AMBIGUOUS_TARGET", surface, "An active contact plane requires one local solid or granular participant");
    }
    const targetId = candidates[0].ofin!.id;
    const reverse = design.getProperty(candidates[0].id, "physics.interfaceParticipant.side") === "plus";
    return { targetId, reverse, ...settlementTarget(world, surface, targetId) };
}

/** An explicit contact already identifies the target, even on a plane without a template. */
export function settlementTarget(world: World, surface: string, targetId: string) {
    const mediumField = world.roles.get(targetId)?.get("settlement");
    const patchField = world.roles.get(surface)?.get("settlement");
    const field = mediumField ? world.fields.get(mediumField) : undefined;
    const compaction = field?.producerId === targetId ? world.compaction.get(field.key) : undefined;
    if (compaction && patchField && field!.key !== world.fields.get(patchField)!.key) {
        throw new ModelError("INVALID_SETTLEMENT", surface, "Compaction requires a single settlement field on the target medium");
    }
    return { compaction, settlementId: compaction ? mediumField : patchField ?? mediumField };
}

/** Bind area and tangent geometry independently of automatic collision detection. */
export function bindPlanes(world: World): Plane[] {
    const { design } = world;
    const planes: Plane[] = [];
    for (const id of [...world.members].filter(item => design.isA(item, "physics.Interface")).sort()) {
        const plane = design.getProperty<IGeometry>(id, "physics.PhysicalDomain.geometry")!;
        if (plane.kind !== "plane" || design.getProperty(id, "physics.Interface.boundaryKind") !== "sharp") continue;
        const frame = bindFrame(design, design.outgoing(id, "physics.domainFrame")[0]?.ofin?.id);
        const point = frame.point(plane.point);
        if (!point.every(Number.isFinite)) throw new ModelError("INVALID_TRANSFORM", id, "Plane origin overflowed");
        const n = frame.vector(plane.normal);
        const length = Math.hypot(...n);
        const normal: Vec3 = [n[0] / length, n[1] / length, n[2] / length];
        planes.push({ id, point, normal, area: design.getProperty<number>(id, "physics.PhysicalDomain.measure") ?? plane.area });
    }
    return planes;
}

/** Bind the selected system's enabled contact templates in deterministic order. */
export function bindSurfaces(world: World, planes = bindPlanes(world)): readonly Surface[] {
    const { design } = world;
    const surfaces: Surface[] = [];
    for (const { id, point, normal: axis, area } of planes) {
        const transferIds: string[] = [];
        let penalty: Surface["penalty"] | undefined;
        for (const binding of design.incoming(id, "physics.transferOnInterface")) {
            const law = binding.oini!.id;
            if (!world.members.has(law) || !design.getProperty(law, "physics.PhysicalLaw.enabled") ||
                design.getProperty(binding.id, "physics.transferOnInterface.mode") !== "contactTemplate") continue;
            transferIds.push(law);
            const params = design.getProperty<ITransferParameters>(law, "physics.Transfer.parameters")!;
            if (params.kind !== "contactPenalty") continue;
            if (penalty) throw new ModelError("INVALID_REACTION", id, "Multiple contact penalties on one interface");
            penalty = params;
        }
        if (!penalty) continue;
        const { targetId, reverse, compaction, settlementId } = target(world, id);
        // The interface normal goes from minus to plus. The reaction points out of the target.
        const normal: Vec3 = reverse ? [(-axis[0]) || 0, (-axis[1]) || 0, (-axis[2]) || 0] : axis;
        surfaces.push({
            id, targetId, penalty, compaction, settlementId, transferIds: transferIds.sort(),
            point, normal, area,
        });
    }
    return surfaces;
}
