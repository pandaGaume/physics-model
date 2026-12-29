/**
 * Resolves the selected system's contact templates, target media and spatial frames at binding.
 * Gravity samples use support coordinates while vector components follow their own declared frame.
 */

import { ModelError, type IPhysicsModel } from "../model/contracts.js";
import type { IConstitutiveParameters, IFrameTransform, IGeometry, ITransferParameters, Vec3 } from "../model/values.js";
import { sampleField } from "./sampling.js";
import type { World } from "./snapshot.js";

/** One enabled plane. Its world-space normal points away from the contacted medium. */
export interface Surface {
    readonly id: string;
    readonly point: Vec3;
    readonly normal: Vec3;
    readonly area?: number;
    readonly targetId: string;
    readonly transferIds: readonly string[];
    readonly penalty: Extract<ITransferParameters, { kind: "contactPenalty" }>;
    readonly compaction?: Extract<IConstitutiveParameters, { kind: "snowCompaction" }>;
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
export function fieldCoordinates(world: World, fieldId: string): (position: Vec3) => Vec3 {
    if (!world.fields.has(fieldId)) throw new ModelError("UNKNOWN_FIELD", fieldId, "Field outside the selected system");
    return bindFrame(world.design, supportFrame(world.design, fieldId)).local;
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
    const { local } = bindFrame(design, support);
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
    let compaction: Surface["compaction"];
    for (const link of design.incoming(targetId, "physics.lawForMedium")) {
        const law = link.oini!.id;
        if (!world.members.has(law) || !design.getProperty(law, "physics.PhysicalLaw.enabled")) continue;
        const params = design.getProperty<IConstitutiveParameters>(law, "physics.ConstitutiveLaw.parameters")!;
        if (params.kind !== "snowCompaction") continue;
        if (compaction) throw new ModelError("MULTIPLE_PRODUCERS", targetId, "Multiple snow compaction laws");
        compaction = params;
    }
    const mediumField = world.roles.get(targetId)?.get("settlement");
    const patchField = world.roles.get(surface)?.get("settlement");
    if (compaction && (!mediumField || (patchField && world.fields.get(mediumField)!.key !== world.fields.get(patchField)!.key))) {
        throw new ModelError("INVALID_SETTLEMENT", surface, "Compaction requires a single settlement field on the target medium");
    }
    if (compaction && mediumField) {
        const initial = world.fields.get(mediumField)!.value;
        const limit = compaction.maxSettlement;
        if (typeof initial === "number" ? initial > limit : initial.some(value => value > limit)) {
            throw new ModelError("INVALID_SETTLEMENT", mediumField, "Initial settlement exceeds the constitutive limit");
        }
    }
    return { targetId, reverse, compaction, settlementId: compaction ? mediumField : patchField ?? mediumField };
}

/** Bind the selected system's enabled contact templates in deterministic order. */
export function bindSurfaces(world: World): readonly Surface[] {
    const { design } = world;
    const surfaces: Surface[] = [];
    for (const id of [...world.members].filter(item => design.isA(item, "physics.Interface")).sort()) {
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
        const plane = design.getProperty<IGeometry>(id, "physics.PhysicalDomain.geometry")!;
        if (plane.kind !== "plane") throw new ModelError("INVALID_CONTACT_SURFACE", id, "Expected a plane");
        const frame = bindFrame(design, design.outgoing(id, "physics.domainFrame")[0]?.ofin?.id);
        const { targetId, reverse, compaction, settlementId } = target(world, id);
        const point = frame.point(plane.point);
        if (!point.every(Number.isFinite)) throw new ModelError("INVALID_TRANSFORM", id, "Plane origin overflowed");
        const n = frame.vector(plane.normal);
        // The interface normal goes from minus to plus. The reaction points out of the target.
        const signedLength = (reverse ? -1 : 1) * Math.hypot(...n);
        const component = (v: number) => v === 0 ? 0 : v / signedLength;
        const normal: Vec3 = [component(n[0]), component(n[1]), component(n[2])];
        surfaces.push({
            id, targetId, penalty, compaction, settlementId, transferIds: transferIds.sort(),
            point, normal,
            area: design.getProperty<number>(id, "physics.PhysicalDomain.measure") ?? plane.area,
        });
    }
    return surfaces;
}
