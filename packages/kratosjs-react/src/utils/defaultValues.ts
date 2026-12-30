import type { SerializedComponent } from '@maxal_studio/kratosjs';
import { getChildComponents, isArrayScope, isLayout } from '../runtime/formTraversal';

/**
 * Extract default values from a schema using the declarative children contract.
 * Layout containers are transparent (recurse into children); array-scope
 * containers (repeaters) seed their own array value from the item template; leaf
 * fields contribute their `default`.
 */
export function extractDefaultValues(components: SerializedComponent[]): Record<string, any> {
	const defaults: Record<string, any> = {};

	components.forEach(component => {
		// Array-scope container (Repeater): seed the array value, never leak item fields.
		if (isArrayScope(component)) {
			if (!component.name) return;
			const template = getChildComponents(component);

			if (component.default !== undefined && Array.isArray(component.default)) {
				defaults[component.name] = component.default;
				return;
			}

			const count =
				typeof component.defaultItems === 'number' && component.defaultItems > 0
					? component.defaultItems
					: typeof (component as any).minItems === 'number' && (component as any).minItems > 0
						? ((component as any).minItems as number)
						: 0;

			if (count > 0 && template.length > 0) {
				const itemDefaults = extractDefaultValues(template);
				defaults[component.name] = Array.from({ length: count }, () => ({ ...itemDefaults }));
			}
			return;
		}

		// Layout container: transparent, recurse into children.
		if (isLayout(component)) {
			Object.assign(defaults, extractDefaultValues(getChildComponents(component)));
			return;
		}

		// Leaf field with a default value.
		if (component.name && component.default !== undefined) {
			defaults[component.name] = component.default;
		}
	});

	return defaults;
}
