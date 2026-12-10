import assert from "assert";
import _locreq from "locreq";
import Collection from "../../../chip-types/collection.js";
import { FieldTypes, ImageValue } from "../../../main.js";
import { assertThrowsAsync } from "../../../test_utils/test-utils.js";
import { withRunningApp } from "../../../test_utils/with-test-app.js";
import { App } from "../../app.js";
import { StructuredArray } from "./structured-array.js";
import { getFieldValueString } from "../../../test_utils/get-field-value-string.js";

const locreq = _locreq(import.meta.dirname);

describe("structured-array", () => {
	it("accepts a simple valid value and rejects an invalid one", async () =>
		withRunningApp(
			(testapp) =>
				class extends testapp {
					collections = {
						...App.BaseCollections,
						invoices: new (class extends Collection {
							fields = {
								entries: new StructuredArray({
									title: new FieldTypes.Text(),
									price: new FieldTypes.Float(),
								}),
							};
						})(),
					};
				},
			async ({ app }) => {
				await app.collections.invoices.suCreate({
					entries: [
						{ title: "pen", price: 1.2 },
						{ title: "apple", price: 2.2 },
					],
				});
				assertThrowsAsync(() =>
					app.collections.invoices.suCreate({
						// @ts-ignore
						entries: [{ title: [], price: 1.2 }],
					})
				);
			}
		));

	it("reports the output type as an array", async () =>
		withRunningApp(
			(testapp) =>
				class extends testapp {
					collections = {
						...App.BaseCollections,
						invoices: new (class extends Collection {
							fields = {
								entries: new StructuredArray({
									title: new FieldTypes.Text(),
									price: new FieldTypes.Float(),
								}),
							};
						})(),
					};
				},
			async ({ app }) => {
				const invoice = await app.collections.invoices.suCreate({
					entries: [{ title: "Hello", price: 999 }],
				});
				await invoice.save(new app.SuperContext());

				// this would throw a TS error if the types were wrong:
				invoice.get("entries")?.[0];
			}
		));

	it("Init subfields properly so it works with single-reference as a subfield", async () =>
		withRunningApp(
			(testapp) =>
				class extends testapp {
					collections = {
						...App.BaseCollections,
						products: new (class extends Collection {
							fields = {
								name: new FieldTypes.Text(),
							};
						})(),
						invoices: new (class extends Collection {
							fields = {
								entries: new StructuredArray({
									product: new FieldTypes.SingleReference(
										"products"
									),
									price: new FieldTypes.Float(),
								}),
							};
						})(),
					};
				},
			async ({ app }) => {
				const pen = await app.collections.products.suCreate({
					name: "pen",
				});
				await app.collections.invoices.suCreate({
					entries: [{ product: pen.id, price: 1.2 }],
				});
			}
		));

	it("should support attachments", async () =>
		withRunningApp(
			(testapp) =>
				class extends testapp {
					collections = {
						...App.BaseCollections,
						products: new (class extends Collection {
							fields = {
								name: new FieldTypes.Text(),
							};
						})(),
						invoices: new (class extends Collection {
							fields = {
								entries: new StructuredArray({
									product: new FieldTypes.SingleReference(
										"products"
									),
								}),
								product: new FieldTypes.SingleReference(
									"products"
								),
							};
						})(),
					};
				},
			async ({ app }) => {
				const pen = await app.collections.products.suCreate({
					name: "pen",
				});
				await app.collections.invoices.suCreate({
					entries: [{ product: pen.id }],
				});
				const list = app.collections.invoices
					.suList()
					.attach({ entries: { product: true }, product: true });
				const result = await list.fetch();
				assert.strictEqual(result.items.length, 1);
				assert.strictEqual(
					getFieldValueString(
						result.items[0]
							?.getAttachments("entries")[0]
							?.get("name")
					),
					"pen"
				);
			}
		));

	it("supports image subfields", () =>
		withRunningApp(
			(testapp) =>
				class extends testapp {
					collections = {
						...App.BaseCollections,
						invoices: new (class extends Collection {
							fields = {
								pages: new StructuredArray({
									image: new FieldTypes.Image(),
								}),
							};
						})(),
					};
				},
			async ({ app }) => {
				const item = await app.collections.invoices.suCreate({
					pages: [
						{
							image: app.fileManager.fromPath(
								locreq.resolve("src/assets/logo.png")
							),
						},
					],
				});
				const item_again = await app.collections.invoices.suGetByID(
					item.id
				);
				assert(
					item_again.get("pages")![0]!.image instanceof ImageValue
				);
			}
		));

	it("ignores unknown subfields", () =>
		withRunningApp(
			(testapp) =>
				class extends testapp {
					collections = {
						...App.BaseCollections,
						invoices: new (class extends Collection {
							fields = {
								pages: new StructuredArray({
									number: new FieldTypes.Int(),
								}),
							};
						})(),
					};
				},
			async ({ app }) => {
				await app.collections.invoices.suCreate({
					pages: [
						{
							number: 1,
							text: "abc",
						},
					],
				});
			}
		));

	it("Properly decodes values for http api requests", () =>
		withRunningApp(
			(testapp) =>
				class extends testapp {
					collections = {
						...App.BaseCollections,
						invoices: new (class extends Collection {
							fields = {
								pages: new StructuredArray({
									image: new FieldTypes.Image(),
								}),
							};
						})(),
					};
				},
			async ({ app, rest_api }) => {
				const item = await app.collections.invoices.suCreate({
					pages: [
						{
							image: app.fileManager.fromPath(
								locreq.resolve("src/assets/logo.png")
							),
						},
					],
				});
				const response = await rest_api.get(
					`/api/v1/collections/invoices/${item.id}`
				);
				assert.strictEqual(
					typeof response.items[0].pages[0].image,
					"string"
				);
			}
		));

	it("Properly marks types for decoded value", () =>
		withRunningApp(
			(testapp) =>
				class extends testapp {
					collections = {
						...App.BaseCollections,
						invoices: new (class extends Collection {
							fields = {
								pages: new StructuredArray({
									image: new FieldTypes.Image(),
								}),
							};
						})(),
					};
				},
			async ({ app }) => {
				const item = await app.collections.invoices.suCreate({
					pages: [
						{
							image: app.fileManager.fromPath(
								locreq.resolve("src/assets/logo.png")
							),
						},
					],
				});
				const invoice = await app.collections.invoices.suGetByID(
					item.id
				);
				assert.strictEqual(
					// this is mostly to test the types. If the types are not
					// set up properly, we'd get a typescript error here.  When
					// refactoring, take into consideration that this test is
					// not much about what happens in runtime.
					typeof invoice.get("pages")?.at(0)?.image?.toUrl(),
					"string"
				);
			}
		));
});
