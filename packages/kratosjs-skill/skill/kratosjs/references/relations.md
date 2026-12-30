# Relations

`static relations(): RelationConfig[]` adds related-record panels to a resource's view page. Each config points at another resource and describes the keys that join them.

```ts
import type { RelationConfig } from '@maxal_studio/kratosjs';
import { OrderItemResource } from './OrderItemResource';

static relations(): RelationConfig[] {
	return [
		{
			name: 'items',                 // unique, used in the relation URL
			resource: OrderItemResource,   // the related resource CLASS
			label: 'Item',
			pluralLabel: 'Products',
			icon: 'Package',
			localKey: 'id',                // field on THIS resource
			foreignKey: 'order',           // field on the related resource that points back here
			relatedKey: 'id',              // field on the related resource (defaults to 'id' / '_id')
		},
	];
}
```

## `RelationConfig`

```ts
{
	name: string;              // unique relation id (used in URLs)
	resource: ResourceClass;   // related resource
	label?: string;
	pluralLabel?: string;
	icon?: string;             // Lucide icon
	group?: { key: string; label: string; icon?: string }; // group several relations under one tab
	localKey: string;          // field on the current resource the foreign key holds (SQL: 'id', Mongo: '_id'; 5.6+: any field, e.g. 'orderNumber')
	foreignKey: string;        // field on the related resource referencing the current one
	relatedKey?: string;       // field on the related resource (defaults to id/_id)
	readOnly?: boolean;        // 5.6+: only show them here (no Add/edit/delete, plain values; adding answers 403)
	headerActions?: boolean;   // 5.6+: false hides the related table's header actions here
	tab?: string | null;       // 5.6+: key of the tab it opens on, null = "All"
}
```

## Has-many (one-to-many)

A parent shows an inline panel of children. Above, an `Order` lists its `OrderItem`s (`localKey: 'id'` on Order ↔ `foreignKey: 'order'` on OrderItem). The panel lets you list, create, edit, and delete children.

## Many-to-many via a join resource

KratosJs models m:n with an **explicit join entity/resource**, not a `m:n` property. Example: `Order` ↔ `Product` through `OrderItem` (which also carries `quantity`, `unitPrice`).

- Give the join its own entity + resource (`OrderItemResource`). Mark it `static hidden = true` so it doesn't clutter the sidebar but stays routable.
- Add a has-many relation from each side to the join resource.
- The join resource's `recordTitleAttribute` can be a function: `(record) => record?.product?.name ?? 'Item'`.

## Relation create sets the FK (v4)

When you create a related record from a parent's relation panel, the server validates the child's form and then sets `foreignKey` to the parent's `localKey` value (keeping its type). The child's `form()` needs no field for the FK, and a client value for it is replaced. Before v4 the FK had to be a (hidden) field of the child form; that field can go.

`readOnly` is about this list, not about rights: who may edit the related resource still can in its own list or after opening a record. Use `static readOnly = true` on the resource for that. Its own row/bulk actions stay visible.

The related table's own `queryBuilder()` rules apply in the panel too (5.6+), as in its own list.

A `localKey` other than the primary key (5.6+) lists by the parent's value, converted to the foreign key's type; an empty value lists nothing and refuses adding. **Before 5.6** the list filtered by the parent's id whatever `localKey` said, while adding used `localKey`.

Related lists accept only the related table's declared filters, sortable columns and tabs (like a resource list).

## Showing related data as identity cells

In the join/child resource's table, render the other side as an image+name deeplink cell (name the column `productCard`, read `row.product`, deeplink to `'products'`). See `references/cells.md` and Gotcha #2.
