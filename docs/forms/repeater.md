---
title: Repeater
---

# Repeater

The repeater field allows you to create repeating groups of fields.

## Basic Usage

```typescript
import { Repeater, TextInput, when } from '@maxal_studio/kratosjs';

Repeater.make('items').schema([
	TextInput.make('name').label('Name').required(),
	TextInput.make('quantity').label('Quantity').numeric().required(),
]);
```

## Schema

Define the fields for each repeater item:

```typescript
Repeater.make('addresses').schema([
	TextInput.make('street').label('Street').required(),
	TextInput.make('city').label('City').required(),
	TextInput.make('zip').label('ZIP').required(),
]);
```

## Conditions and Locked Fields

Conditions and rules work inside an item. A name that is a field of the item reads that item;
any other name reads the form around it:

```typescript
Repeater.make('lines').schema([
	TextInput.make('kind'),
	TextInput.make('reason').hidden(when.field('kind').ne('refund')).required(), // `kind` of this item
	TextInput.make('price').disabled(when.field('status').eq('closed')), // `status` of the form
]);
```

The server saves only what the user may edit, as for [the form's own fields](/forms/overview#what-the-server-saves).
On an edit, a locked field keeps the value its item has in the database. Items have no key, so
the server recognises an item by its values:

- An item can be moved, edited or deleted; its locked values go with it.
- In a new item a locked field stays empty. Set it in `beforeCreate` / `beforeUpdate`, or mark the
  field `.dehydrated()` to save what the form sends.
- A program that sends items to the API should send back each item as it read it. An item whose
  locked fields are left out while other fields change counts as a new one.

## Default Items

Set the default number of items:

```typescript
Repeater.make('items').schema([...]).defaultItems(3);
```

## Min Items

Set the minimum number of items (the server checks it too; a stored list that is
already shorter can be saved, but not shrink):

```typescript
Repeater.make('items').schema([...]).minItems(1);
```

## Max Items

Set the maximum number of items (checked on the server; a stored list that is already longer can
be saved, but not grow):

```typescript
Repeater.make('items').schema([...]).maxItems(10);
```

## Addable

Control if items can be added. The server refuses more items than are stored:

```typescript
Repeater.make('items').schema([...]).addable(false);
```

## Deletable

Control if items can be deleted. The server refuses fewer items than are stored, and gives the
locked values of a stored item to the one that takes its place:

```typescript
Repeater.make('items').schema([...]).deletable(false);
```

## Reorderable

Control if items can be reordered:

```typescript
Repeater.make('items').schema([...]).reorderable(false);
```

## Item Label

Set a custom label for each item. A plain text gets the item's number; `{field}` shows that
field of the item:

```typescript
Repeater.make('items').schema([...]).itemLabel('Item'); // Item 1, Item 2
Repeater.make('items').schema([...]).itemLabel('Product: {name}');
```

## Collapsible

Make items collapsible:

```typescript
Repeater.make('items').schema([...]).collapsible();
```

## Label

```typescript
Repeater.make('items').label('Items');
```

## Default Value

```typescript
Repeater.make('items').default([
	{ name: 'Item 1', quantity: 1 },
	{ name: 'Item 2', quantity: 2 },
]);
```

## Required

```typescript
Repeater.make('items').required();
```

## Helper Text

```typescript
Repeater.make('items').helperText('Add multiple items');
```

## Hints

```typescript
Repeater.make('items').hint('Add items to the list').hintIcon('Plus');
```

## Complete Example

```typescript
Repeater.make('addresses')
	.label('Addresses')
	.schema([
		TextInput.make('street').label('Street').required(),
		TextInput.make('city').label('City').required(),
		TextInput.make('zip').label('ZIP').required(),
	])
	.defaultItems(1)
	.minItems(1)
	.maxItems(5)
	.addable(true)
	.deletable(true)
	.reorderable(true)
	.collapsible()
	.itemLabel('Address')
	.hint('Add multiple addresses')
	.hintIcon('MapPin');
```

## Storage

A repeater's value is a list of objects, one per row, saved under the repeater's name: map
it to a JSON column (`{ type: 'json' }` in MikroORM) or an embedded array (MongoDB).

The server accepts only a list of objects (`400` otherwise) and keeps, in each row, only the
fields the repeater's schema declares, nested repeaters included. Row fields are type-checked
like the form's own (a text field must be a string, a select one of its options).

Other ways to edit JSON: there is no JSON field. A `Textarea` on a JSON column saves the text
itself (a JSON string, not an object), so parse it in a `beforeCreate`/`beforeUpdate` hook if
you need an object. Field names with dots (`settings.theme`) are not supported in forms: the
value is not saved.
