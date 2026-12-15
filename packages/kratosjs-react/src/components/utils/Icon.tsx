import React, { useEffect, useState } from 'react';
import {
	Archive,
	Boxes,
	Check,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ChevronUp,
	Eye,
	LayoutGrid,
	Loader2,
	MoreVertical,
	Music,
	Pencil,
	Play,
	Plus,
	Table,
	Trash2,
	X,
	type LucideProps,
} from 'lucide-react';

export type IconName = string;

export interface IconProps {
	name: IconName;
	size?: number | string;
	color?: string;
	className?: string;
	strokeWidth?: number;
}

type IconComponent = React.ComponentType<LucideProps>;
type IconImports = Record<string, () => Promise<{ default: IconComponent }>>;

/**
 * Icons the admin UI itself renders by name. Bundled so the chrome paints without a
 * flash; every other icon (resource, navigation, action icons from the server) is
 * fetched on demand, one small chunk per icon, instead of shipping all of Lucide.
 */
const loaded = new Map<string, IconComponent | null>(
	Object.entries({
		Archive,
		Boxes,
		Check,
		ChevronDown,
		ChevronLeft,
		ChevronRight,
		ChevronUp,
		Eye,
		LayoutGrid,
		Loader2,
		MoreVertical,
		Music,
		Pencil,
		Play,
		Plus,
		Table,
		Trash2,
		X,
	}),
);
const pending = new Map<string, Promise<IconComponent | null>>();

let importsPromise: Promise<{ imports: IconImports; byPascal: Map<string, string> }> | null = null;

/** Lucide's per-icon import map (kebab-case keys, aliases included), loaded once. */
function loadImports() {
	importsPromise ??= import('lucide-react/dynamicIconImports').then(mod => {
		const imports = mod.default as unknown as IconImports;
		// kebab → PascalCase is how Lucide names its exports ("loader-2" → "Loader2").
		const byPascal = new Map<string, string>();
		for (const kebab of Object.keys(imports)) {
			byPascal.set(
				kebab.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase()),
				kebab,
			);
		}
		return { imports, byPascal };
	});
	return importsPromise;
}

function loadIcon(name: string): Promise<IconComponent | null> {
	let promise = pending.get(name);
	if (!promise) {
		promise = loadImports()
			.then(({ imports, byPascal }) => {
				// Accept the export spellings too: `RocketIcon`, `LucideRocket`, and kebab-case.
				const base = name.replace(/^Lucide(?=[A-Z])/, '').replace(/(?<=.)Icon$/, '');
				const kebab = [name, base].map(n => (imports[n] ? n : byPascal.get(n))).find(Boolean);
				return kebab ? imports[kebab]().then(mod => mod.default) : null;
			})
			.catch(() => null)
			.then(component => {
				loaded.set(name, component);
				if (!component) console.warn(`Icon "${name}" not found in Lucide icons`);
				return component;
			});
		pending.set(name, promise);
	}
	return promise;
}

/**
 * Icon component that renders Lucide icons by name
 *
 * @example
 * <Icon name="Check" size={24} color="green" />
 * <Icon name="X" className="text-red-500" />
 *
 * @see https://lucide.dev/icons for available icon names
 */
export const Icon: React.FC<IconProps> = ({ name, size = 24, color, className = '', strokeWidth = 2 }) => {
	const [, setVersion] = useState(0);
	const Component = loaded.get(name);

	useEffect(() => {
		if (loaded.has(name)) return;
		let active = true;
		loadIcon(name).then(() => active && setVersion(v => v + 1));
		return () => {
			active = false;
		};
	}, [name]);

	if (!Component) return null;
	return <Component size={size} color={color} className={className} strokeWidth={strokeWidth} />;
};

// Re-export all Lucide icons for direct (tree-shakable) use
export * from 'lucide-react';
export * as LucideIcons from 'lucide-react';
