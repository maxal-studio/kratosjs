import { afterEach, describe, expect, it } from 'vitest';
import {
	Action,
	Field,
	FormBlock,
	FormBuilder,
	SelectFilter,
	SelectInput,
	TableBuilder,
	TextBlock,
	TextColumn,
	TextInput,
} from '../src';
import { applyFormConfiguration, applyTableConfiguration } from '../src/panel/applyGlobalConfiguration';

const formOf = (name: string) =>
	FormBuilder.make().schema([SelectInput.make(name).options({ a: 'A' }), TextInput.make('reason')]);
const placeholders = (form: any) => form.components.map((component: any) => component.placeholder);

describe('Field.configureUsing', () => {
	afterEach(() => Field.clearConfigurations());

	it("reaches the fields of actions' dialogs and of page forms, once", () => {
		const seen: string[] = [];
		Field.configureUsing((field: any) => {
			seen.push(field.getName());
			if (field instanceof SelectInput) field.placeholder('Choose one');
		});
		const shared = formOf('shared');
		const table = TableBuilder.make()
			.actions([Action.make('close').form(formOf('row')), Action.make('reopen').form(shared)])
			.bulkActions([Action.make('move').form(shared) as any])
			.headerActions([Action.make('wipe').form(formOf('header'))]);
		applyTableConfiguration(table);
		applyTableConfiguration(TableBuilder.make().actions([Action.make('again').form(shared)]));

		const json = table.toJSON();
		for (const action of [...json.actions!, ...json.bulkActions!, ...json.headerActions!]) {
			expect(placeholders(action.form), action.name).toEqual(['Choose one', undefined]);
		}
		expect(seen.filter(name => name === 'shared')).toHaveLength(1);

		const block = FormBlock.make(formOf('lookup'));
		expect(placeholders(block.toJSON().form)).toEqual(['Choose one', undefined]);
		expect(placeholders(block.getForm())).toEqual(['Choose one', undefined]);
		expect(seen.filter(name => name === 'lookup')).toHaveLength(1);
	});

	it('still reaches the form of a resource', () => {
		Field.configureUsing((field: any) => field.placeholder?.('Here'));
		const form = formOf('own');
		applyFormConfiguration(form);
		expect(placeholders(form.toJSON())).toEqual(['Here', 'Here']);
	});
});

describe('an action', () => {
	it("sends the text of its form's button only when it has one", () => {
		const action = Action.make('close').label('Close…').form(formOf('x'));
		expect(action.toJSON()).not.toHaveProperty('submitLabel');
		expect(action.submitLabel('Close now').toJSON()).toMatchObject({ submitLabel: 'Close now' });
	});
});

describe('a filter without a label', () => {
	it.each([
		['state', 'Review'],
		['reviewState', 'Review state'],
		['review_state', 'Review state'],
		['author.name', 'Author name'],
	])('%s is called %s', (name, label) => {
		const table = TableBuilder.make()
			.columns([TextColumn.make('state').label('Review')])
			.filters([SelectFilter.make(name).options({ a: 'A' })]);
		expect(table.toJSON().filters![0].label).toBe(label);
	});

	it('keeps the label it has', () => {
		const table = TableBuilder.make()
			.columns([TextColumn.make('state').label('Review')])
			.filters([SelectFilter.make('state').label('Mine')]);
		expect(table.toJSON().filters![0].label).toBe('Mine');
	});
});

describe('TextBlock', () => {
	it('is sent with what was set', () => {
		expect(TextBlock.make('Three wait').title('Reviews').tone('warning').link('Open', '/reviews').toJSON()).toEqual(
			{
				type: 'text',
				text: 'Three wait',
				title: 'Reviews',
				tone: 'warning',
				link: { label: 'Open', url: '/reviews' },
			},
		);
	});

	it.each(['javascript:alert(1)', '//evil.example', '/\\evil.example', 'reviews', 'data:text/html,x'])(
		'refuses the address %s',
		url => expect(() => TextBlock.make('x').link('Open', url)).toThrow(/link/),
	);
});
