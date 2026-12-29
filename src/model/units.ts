/**
 * Connects field roles and legacy spellings in the JSON catalogue to Quantia's registered quantities.
 * Unit keys and symbols are resolved here. Numeric samples are converted at session binding.
 */

import { quantityNames, quantityUnits, resolveQuantityKind } from "@spacexr/quantia";
import { ModelError } from "./contracts.js";
import catalogue from "./physics.schema.json" with { type: "json" };

const quantities = new Map<string, string>();
for (const name of quantityNames()) {
    quantities.set(name.toLowerCase(), name);
    const kind = resolveQuantityKind(name)?.toLowerCase();
    if (kind && !quantities.has(kind)) quantities.set(kind, name);
}

type Role = keyof typeof catalogue.fieldRoles;
interface RoleRule {
    readonly name: Role;
    readonly quantity: string;
    readonly components: readonly number[] | "species";
}

// The catalogue describes field shapes. Quantia owns quantity identity and units.
const rules = new Map<string, RoleRule>();
for (const name of Object.keys(catalogue.fieldRoles) as Role[]) {
    const rule = catalogue.fieldRoles[name];
    const { quantity, components } = rule;
    if (!quantityUnits(quantity) || (typeof components === "string" && components !== "species")) {
        throw new ModelError("INVALID_FIELD_ROLE", name, "Invalid components or missing Quantia quantity " + quantity);
    }
    if ("alias" in rule) quantities.set(rule.alias.toLowerCase(), quantity);
    rules.set(name.toLowerCase(), { name, quantity, components });
}

/** Only catalogue roles are case-insensitive. Extension roles retain their exact spelling. */
export function fieldRule(role: string): RoleRule | undefined {
    return rules.get(role.toLowerCase());
}

/** Resolve a field quantity or physical role alias to its concrete Quantia registry name. */
export function registeredQuantity(quantityKind: string): string | undefined {
    return quantities.get(quantityKind.toLowerCase());
}

/** Resolve equivalent spellings to the same unit key without rewriting the design's values. */
export function checkUnit(subjectId: string, quantityKind: string, unit: string): string {
    const quantity = registeredQuantity(quantityKind);
    if (quantity) {
        const units = quantityUnits(quantity)!;
        if (Object.hasOwn(units, unit)) return unit;
        const symbol = unit.replaceAll("^2", "²").replaceAll("^3", "³");
        const match = Object.keys(units).find(name => units[name].symbol === symbol);
        if (match !== undefined) return match;
    } else return unit; // An extension owns units for its unregistered quantity kinds.
    throw new ModelError("INVALID_UNIT", subjectId, unit + " is not a unit of " + quantityKind);
}
