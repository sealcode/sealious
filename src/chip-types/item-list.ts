/* eslint-disable no-await-in-loop */
import Collection from "./collection.js";
import { BadContext, NotFound, BadSubjectAction } from "../response/errors.js";
import type { QueryStage } from "../datastore/query-stage.js";
import sealious_to_mongo_sort_param from "../utils/mongo-sorts.js";
import { stringify as csvStringify } from "csv-stringify/sync";
import type { ExtractFilterParams } from "./field.js";
import type Context from "../context.js";
import Query from "../datastore/query.js";
import type CollectionItem from "./collection-item.js";
import { ItemListResult } from "./item-list-result.js";

type FilterT<T extends Collection> = Partial<{
	[FieldName in keyof T["fields"]]: ExtractFilterParams<
		T["fields"][FieldName]
	> | null;
}>;

type PaginationParams = {
	page: number;
	items: number;
	forward_buffer: number;
};

export type SortParams<T extends Collection> = Partial<
	{
		[key in keyof T["fields"]]: keyof typeof sealious_to_mongo_sort_param;
	} & Partial<{
		"_metadata.created_at": keyof typeof sealious_to_mongo_sort_param;
		"_metadata.modified_at": keyof typeof sealious_to_mongo_sort_param;
	}>
>;

type AllInOneParams<T extends Collection> = {
	search: Parameters<ItemList<T>["search"]>[0];
	sort: Parameters<ItemList<T>["sort"]>[0];
	filter: Parameters<ItemList<T>["filter"]>[0];
	pagination: Parameters<ItemList<T>["paginate"]>[0];
	attachments: Parameters<ItemList<T>["attach"]>[0];
};

/** Which fields to fetch attachments for. Can be nested, as one
 * resource can point to another one and that one can also have
 * attachments
 */
export type AttachmentOptions<T extends Collection> = Partial<{
	[key in keyof T["fields"]]: any;
}>;

export default class ItemList<T extends Collection> {
	public fields_with_attachments_fetched: string[] = [];
	private _attachments_options: AttachmentOptions<T> = {};
	private _filter: FilterT<T>;
	private _ids: string[];
	private _search: string;
	private _sort: SortParams<T>;
	private context: Context;
	private collection: Collection;
	private aggregation_stages: QueryStage[] = [];
	private await_before_fetch: Promise<any>[] = [];
	private is_paginated = false;
	private is_sorted = false;
	private pagination: Partial<PaginationParams> = {};

	constructor(collection: T, context: Context) {
		this.context = context;
		this.collection = collection;
	}

	filter(filter?: FilterT<T>): ItemList<T> {
		if (this._filter) {
			throw new Error("Filter already set");
		}
		if (!filter) {
			return this;
		}
		this._filter = filter;
		for (const [field_name, filter_value] of Object.entries(filter)) {
			this.context.app.Logger.debug3(
				"ITEM",
				"Setting filter for field:",
				{ [field_name]: filter_value }
			);
			if (!this.collection.fields[field_name]) {
				throw new Error(
					`Unknown field: '${field_name}' in '${this.collection.name}' collection`
				);
			}

			const fieldName = this.collection.fields[field_name];

			if (!fieldName) {
				throw Error("collection field is missing");
			}

			const promise = fieldName
				.getAggregationStages(this.context, filter_value)
				.then((stages) => {
					this.aggregation_stages.push(...stages);
					this.context.app.Logger.debug3(
						"ITEM",
						"Adding aggregation stage for field",
						JSON.stringify({ [field_name]: stages })
					);
				});
			this.await_before_fetch.push(promise);
		}
		return this;
	}

	static parsePaginationParams(
		params: Partial<PaginationParams>
	): Partial<PaginationParams> {
		return Object.fromEntries(
			Object.entries(params).map(([key, value]) => [
				key,
				typeof value === "string" ? parseInt(value) : value,
			])
		);
	}

	paginate(pagination_params?: Partial<PaginationParams>): ItemList<T> {
		if (pagination_params) {
			this.pagination = ItemList.parsePaginationParams(pagination_params);
			this.is_paginated = true;
		}
		return this;
	}

	search(term?: string): ItemList<T> {
		if (!term) {
			return this;
		}
		if (this._search) {
			throw new Error("Search term already set");
		}
		this.aggregation_stages.push({
			$match: {
				$text: {
					$search: term.toString(),
					$caseSensitive: false,
					$diacriticSensitive: false,
				},
			},
		});
		return this;
	}

	ids(ids: string[]): ItemList<T> {
		if (this._ids) {
			throw new Error("ids already filtered");
		}
		this.aggregation_stages.push(
			...Query.fromSingleMatch({
				id: { $in: ids },
			}).toPipeline()
		);
		this._ids = ids;
		return this;
	}

	namedFilter(filter_name: string): ItemList<T> {
		const filterName = this.collection.named_filters[filter_name];
		if (!filterName) {
			throw Error("collection filter is missing");
		}

		this.await_before_fetch.push(
			filterName.getFilteringQuery().then((query) => {
				this.aggregation_stages.push(...query.toPipeline());
			})
		);
		return this;
	}

	attach(attachment_options?: AttachmentOptions<T>): ItemList<T> {
		if (attachment_options === undefined || !attachment_options) {
			return this;
		}
		this.context.app.Logger.debug3(
			"ITEM LIST",
			"Attaching fields:",
			attachment_options
		);
		//can be called multiple times
		for (const [field_name] of Object.entries(attachment_options)) {
			if (!this.collection.fields[field_name]) {
				throw new NotFound(
					`Given field ${field_name} is not declared in collection!`
				);
			}

			this.fields_with_attachments_fetched.push(
				field_name as unknown as keyof T["fields"] & string
			);
		}
		this._attachments_options = attachment_options;
		return this;
	}

	private async fetchAttachments(items: CollectionItem<T>[]) {
		const promises: Promise<any>[] = [];
		let attachments: { [id: string]: CollectionItem<T> } = {};
		for (const field_name of this.fields_with_attachments_fetched) {
			const collection = this.collection;
			this.context.app.Logger.debug2(
				"ATTACH",
				`Loading attachments for ${field_name}`
			);

			const field = collection.fields[field_name];

			if (!field) {
				throw Error("collection field is missing");
			}

			promises.push(
				field
					.getAttachments(
						this.context,
						items.map(
							(item) => item.get(field_name as any) as unknown
						),
						this._attachments_options[
							field_name as keyof T["fields"]
						]
					)
					.then((attachmentsList) => {
						attachments = {
							...attachments,

							...attachmentsList.flattenWithAttachments(),
						};
						this.context.app.Logger.debug3(
							"ATTACH",
							`Fetched attachments for ${field_name}:`,
							attachmentsList
						);
					})
			);
		}
		await Promise.all(promises);
		return attachments;
	}

	async addPolicyStagesToPipeline() {
		const method = this._ids?.length > 0 ? "show" : "list";
		const stages = await this.collection
			.getPolicy(method)
			.getRestrictingQuery(this.context)
			.then((query) => {
				const pipeline = query.toPipeline();
				return pipeline;
			});
		this.aggregation_stages.push(...stages);
	}

	/**
	 * execute crated database request
	 */
	async fetch(
		{ is_http_api_request } = { is_http_api_request: false }
	): Promise<ItemListResult<T>> {
		await this.addPolicyStagesToPipeline();
		const result = await this.collection
			.getPolicy("show")
			.check(this.context);
		if (result !== null && !result.allowed) {
			throw new BadContext(result.reason);
		}
		const aggregation_stages = await this.getAggregationStages();
		const documents = await this.context.app.Datastore.aggregate(
			this.collection.name,
			aggregation_stages,
			{}
		);
		const item_promises: Promise<CollectionItem<T>>[] = [];
		for (const document of documents) {
			const item = this.collection.createFromDB(document);
			item_promises.push(
				item.decode(this.context, is_http_api_request) as Promise<
					CollectionItem<T>
				>
			);
		}
		let items = await Promise.all(item_promises);
		if (this._ids && !this.is_sorted) {
			items = items.sort((a, b) =>
				this._ids.indexOf(a.id) < this._ids.indexOf(b.id) ? -1 : 1
			);
		}
		const attachments = await this.fetchAttachments(items);
		if (is_http_api_request) {
			const decodePromises = Object.values(attachments).map(
				(attachment) => {
					if (attachment.body.is_decoded) {
						attachment.body.is_decoded = false;
					}
					return attachment.decode(this.context, is_http_api_request);
				}
			);
			await Promise.all(decodePromises);
		}
		return new ItemListResult(
			items,
			this.fields_with_attachments_fetched,
			attachments
		);
	}

	/**
	 * execute crated database request
	 */
	async stream(
		{ is_http_api_request } = { is_http_api_request: false }
	): Promise<AsyncGenerator<CollectionItem<T>, void>> {
		if (Object.keys(this._attachments_options).length) {
			throw new Error("Attachments are not supported with .stream()");
		}
		await this.addPolicyStagesToPipeline();
		const result = await this.collection
			.getPolicy("show")
			.check(this.context);
		if (result !== null && !result.allowed) {
			throw new BadContext(result.reason);
		}

		const aggregation_stages = await this.getAggregationStages();
		const cursor = this.context.app.Datastore.db
			.collection(this.collection.name)
			.aggregate(aggregation_stages);
		cursor.batchSize(100);
		const that = this;
		return (async function* (): AsyncGenerator<CollectionItem<T>, void> {
			while (await cursor.hasNext()) {
				const document = (await cursor.next())!;
				const item = that.collection.createFromDB(document);
				await (item.decode(
					that.context,
					is_http_api_request
				) as Promise<CollectionItem<T>>);
				yield item as CollectionItem<T>;
			}
		})();
	}

	/**
	 * execute crated database request and return one item
	 */
	async fetchOne(
		{ is_http_api_request } = { is_http_api_request: false }
	): Promise<CollectionItem<T> | null> {
		this.paginate({ items: 1 });
		const result = await this.fetch({ is_http_api_request });

		return result.items[0] || null;
	}

	async toCSV(): Promise<string> {
		const result = await this.fetch();
		const rows = [Collection.getFieldnames(this.collection)];
		for (const item of result.items) {
			const row = [];
			if (!rows[0]) {
				throw Error("collection filed is empty");
			}

			for (const field of rows[0]) {
				row.push(String(item.get(field as any)));
			}
			rows.push(row);
		}
		return csvStringify(rows);
	}

	public async getAggregationStages() {
		await Promise.all(this.await_before_fetch);
		this.await_before_fetch = [];
		return [
			...this.aggregation_stages,
			...(await this.getSortingStages()),
			...this.getPaginationStages(),
		];
	}

	public sort(sort_params?: SortParams<T>) {
		if (!sort_params) {
			return this;
		}
		this.is_sorted = true;
		this._sort = sort_params;
		return this;
	}

	public setParams(params: Partial<AllInOneParams<T>>) {
		return this.filter(params.filter)
			.paginate(params.pagination)
			.sort(params?.sort)
			.search(params?.search)
			.attach(params?.attachments);
	}

	private async getSortingStages(): Promise<QueryStage[]> {
		if (!this.is_sorted) {
			if (this._ids?.length) {
				return [
					{
						$addFields: {
							__order: { $indexOfArray: [this._ids, "$id"] },
						},
					} as QueryStage,
					// 3. Sort by that temporary index field in ascending order
					{ $sort: { __order: 1 } },
					// 4. Remove the temporary field from the final output
					{ $project: { __order: 0 } } as QueryStage,
				];
			}
			return [];
		}
		const $sort: { [field_name: string]: -1 | 1 } = {};
		for (const [field_name, sort_value] of Object.entries(this._sort)) {
			if (sort_value === undefined) {
				continue;
			}
			const mongo_sort_param = sealious_to_mongo_sort_param[sort_value];
			if (!mongo_sort_param) {
				const available_sort_keys = Object.keys(
					sealious_to_mongo_sort_param
				).join(", ");
				throw new BadSubjectAction(
					`Unknown sort key: ${JSON.stringify(
						this._sort[field_name]
					)}. Available sort keys are: ${available_sort_keys}.`
				);
			}
			$sort[
				// eslint-disable-next-line no-await-in-loop
				(await this.collection.fields[field_name]?.getValuePath()) ||
					field_name
			] = mongo_sort_param as -1 | 1;
		}
		return [{ $sort }];
	}

	private getPaginationStages(): QueryStage[] {
		if (!this.is_paginated) {
			return [];
		}
		const full_pagination_params: PaginationParams = {
			page: 1,
			items: 10,
			forward_buffer: 0,
			...this.pagination,
		};
		const $skip =
			(full_pagination_params.page - 1) * full_pagination_params.items;
		const $limit =
			full_pagination_params.items +
				full_pagination_params.forward_buffer || 0;
		// prettier-ignore
		return [ {$skip}, {$limit} ];
	}

	addCustomAggregationStages(stages: QueryStage[]) {
		this.aggregation_stages.push(...stages);
		return this;
	}
}
