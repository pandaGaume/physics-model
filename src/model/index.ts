/**
 * Public ESM entry for declaring, compiling and inspecting a model or generating TypeScript.
 * A consumer can use the graph and its types independently of any classical simulation.
 */

export { ModelError } from "./contracts.js";
export type {
    IAttributeView, IDefinitionView, IInstanceView, ILinkDefinitionView, IRelationView,
    ICompiledModel, IModelClasses, IModelDocument, IModelLink, IModelNode, IModelProperty, IPhysicsModel, IResourceRef,
    ISessionGraph, ModelRule,
} from "./contracts.js";
export { PhysicsSchema, type AttributeKind, type IAttributeOptions, type ILinkOptions } from "./schema.js";
export { createPhysicsSchema } from "./physics.js";
export { compileModel, loadModel } from "./model.js";
export { generateTypescript, TypescriptClassBuilder } from "./generation.js";
export type {
    IComposition, IConstitutiveParameters, IFieldValue, IFrameTransform, IGeometry, IPose3,
    ISampling, ISpeciesAmount, ISupport, ITransferParameters, Mat3, Quat, Vec3,
} from "./values.js";
