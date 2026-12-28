import React, { useEffect, useRef } from 'react';
import { useFormContext } from 'react-hook-form';
import { Button } from '../components/ui/Button';
import { translate } from '../i18n/activeLocale';
import { MaskedValue } from './MaskedValue';
import { useMaskedForm } from './MaskedForm';
import type { MaskedFlag } from './MaskedRecord';

/**
 * A masked field in an edit form: the mask (which the user may reveal) until they choose to
 * change it. Only then is it a form field, so an unchanged value is never sent.
 */
export function MaskedField({
	field,
	children,
}: {
	field: { name?: string; label?: string; disabled?: unknown; readOnly?: unknown; masked?: MaskedFlag };
	/** The field's own component, to type a new value. */
	children: React.ReactNode;
}) {
	const { masks, changing: changingNames, setChanging } = useMaskedForm();
	const { unregister, setValue } = useFormContext();
	const name = field.name!;
	const label = field.label ?? name;
	const changing = changingNames.has(name);

	// The button just pressed is gone: the focus moves to what took its place
	const container = useRef<HTMLDivElement>(null);
	const pressed = useRef(false);
	useEffect(() => {
		if (!pressed.current) return;
		pressed.current = false;
		container.current
			?.querySelector<HTMLElement>(
				changing ? 'input, textarea, select, [contenteditable="true"], button' : '[data-masked-change]',
			)
			?.focus();
	}, [changing]);
	const change = (next: boolean) => {
		pressed.current = true;
		if (next) setValue(name, '');
		else unregister(name);
		setChanging(name, next);
	};

	if (changing) {
		return (
			<div ref={container}>
				{children}
				<Button type="button" variant="ghost" size="sm" onClick={() => change(false)}>
					{translate('core:masked.keep')}
				</Button>
			</div>
		);
	}
	return (
		<div ref={container} className="mb-4">
			<div className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">{label}</div>
			<div className="flex min-h-9 flex-wrap items-center gap-2 text-sm text-fg">
				<MaskedValue mask={masks[name]} field={name} label={label} masked={field.masked ?? true} />
				{field.disabled !== true && !field.readOnly && (
					<Button
						type="button"
						variant="secondary"
						size="sm"
						data-masked-change
						aria-label={translate('core:masked.change_label', { label })}
						onClick={() => change(true)}>
						{translate('core:masked.change')}
					</Button>
				)}
			</div>
		</div>
	);
}
