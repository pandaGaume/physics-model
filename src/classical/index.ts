/**
 * Public ESM entry for running classical sessions on a compiled physical system.
 * It exports the simulation factory and the contracts used by callers and host evaluators.
 */

export type {
    IBodyView, IContactView, IContribution, IExternalLoad, IFieldView, IInterfaceView, IPhysicsSimulation, IReadonlyPhysicalSnapshot,
    ISimulationLaw, ISimulationOptions, ISimulationSnapshot, IStepBalance, IStepDiagnostic, IStepReport, IWrench, NumericValue,
} from "./contracts.js";
export { createSimulation } from "./simulation.js";
