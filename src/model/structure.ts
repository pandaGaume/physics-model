/**
 * Checks design relationships, including acyclic hierarchies, and validates material data.
 * Composition and species invariants remain local to the physical types that declare them.
 */

import { ModelError, type IPhysicsModel } from "./contracts.js";
import type { IComposition, ISpeciesAmount } from "./values.js";

// Check one directed relation at a time. Shared parents are valid in a DAG.
function checkAcyclic(model: IPhysicsModel, role: string): void {
    const edges = new Map<string, string[]>();
    const indegree = new Map<string, number>();
    for (const { id } of model.instances(role)) {
        const { ini, fin } = model.ends(id);
        const outgoing = edges.get(ini) ?? [];
        outgoing.push(fin);
        edges.set(ini, outgoing);
        if (!indegree.has(ini)) indegree.set(ini, 0);
        indegree.set(fin, (indegree.get(fin) ?? 0) + 1);
    }
    const ready = [...indegree.keys()].filter(id => indegree.get(id) === 0);
    for (const id of ready) {
        for (const target of edges.get(id) ?? []) {
            const remaining = indegree.get(target)! - 1;
            indegree.set(target, remaining);
            if (remaining === 0) ready.push(target);
        }
    }
    for (const [id, count] of indegree) {
        if (count) throw new ModelError("CYCLIC_RELATION", id, "Cycle in " + role);
    }
}

/** Check the directed structures before following any hierarchy or comparing frames. */
export function checkStructure(model: IPhysicsModel): void {
    for (const { id } of model.instances("physics.includes")) {
        const { ini, fin } = model.ends(id);
        if (ini === fin) throw new ModelError("SELF_REFERENCE", id, "A system cannot include itself");
    }
    for (const role of ["physics.domainPartOf", "physics.frameParent", "physics.bodyPart", "physics.precedes"]) {
        checkAcyclic(model, role);
    }
    // Only the scope explicitly expressed by stateOf belongs to this rule.
    const scope = (id: string) => new Set(model.outgoing(id, "physics.stateOf").map(link => link.ofin));
    for (const { id } of model.instances("physics.precedes")) {
        const { ini, fin } = model.ends(id);
        const before = scope(ini), after = scope(fin);
        if (before.size !== after.size || [...before].some(item => !after.has(item))) {
            throw new ModelError("INCONSISTENT_SCOPE", id, "Successive states must describe the same representations");
        }
    }
}

function checkSpecies(id: string, species: string, seen: Set<string>): void {
    if (typeof species !== "string" || !species.trim() || seen.has(species)) {
        throw new ModelError("INVALID_SPECIES", id, "Expected distinct, non-empty species ids");
    }
    seen.add(species);
}

function checkComposition(id: string, composition: IComposition): void {
    const { basis, components } = composition;
    if ((basis !== "mass" && basis !== "mole") || !Array.isArray(components)) {
        throw new ModelError("INVALID_COMPOSITION", id, "Expected a mass or mole composition");
    }
    let total = 0;
    const seen = new Set<string>();
    for (const entry of components) {
        checkSpecies(id, entry?.speciesId, seen);
        if (!Number.isFinite(entry.fraction) || entry.fraction < 0 || entry.fraction > 1) {
            throw new ModelError("INVALID_COMPOSITION", id, "Expected species fractions in [0,1]");
        }
        total += entry.fraction;
    }
    if (Math.abs(total - 1) > 1e-9) {
        throw new ModelError("INVALID_COMPOSITION", id, "Species fractions must sum to one");
    }
}

/** Validate the material data supplied by each medium, including a zero gas inventory. */
export function checkMedia(model: IPhysicsModel): void {
    for (const { id } of model.instances("physics.Medium")) {
        const mode = model.getProperty(id, "physics.Medium.thermalMode");
        if (mode !== "none" && model.getProperty(id, "physics.Medium.initialTemperature") === undefined) {
            throw new ModelError("MISSING_TEMPERATURE", id, "A thermal medium requires an initial temperature");
        }
        if (mode === "lumped" && model.getProperty(id, "physics.Medium.thermalCapacity") === undefined) {
            throw new ModelError("MISSING_CAPACITY", id, "A lumped medium requires a total heat capacity");
        }
        const composition = model.getProperty<IComposition>(id, "physics.Medium.composition");
        if (composition) checkComposition(id, composition);
        const amounts = model.getProperty<readonly ISpeciesAmount[]>(id, "physics.FluidMedium.initialMoles");
        if (!amounts) continue;
        if (!amounts.length) throw new ModelError("INVALID_SPECIES", id, "An inventory must identify at least one species");
        const seen = new Set<string>();
        for (const entry of amounts) {
            checkSpecies(id, entry?.speciesId, seen);
            if (!Number.isFinite(entry.moles) || entry.moles < 0 || !Number.isFinite(entry.molarMass) || entry.molarMass <= 0) {
                throw new ModelError("INVALID_SPECIES", id, "Expected nonnegative moles and a positive molar mass");
            }
        }
    }
}
