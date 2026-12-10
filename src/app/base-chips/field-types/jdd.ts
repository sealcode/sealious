import {
	Context,
	Field,
	type TextValue,
	type ValidationResult,
} from "../../../main.js";
import Text from "./text.js";
import JsonObject from "./json-object.js";
import { StructuredArray } from "./structured-array.js";

export type JDDocument = Array<{
	component_name: TextValue;
	args: Record<string, unknown>;
}>;

export default class JDD extends StructuredArray<{
	component_name: Text;
	args: JsonObject;
}> {
	typeName = "jdd";

	constructor(private allowedComponents: string[] | null = null) {
		super({
			component_name: new Text(),
			args: new JsonObject(),
		});
	}

	async isProperValue(
		context: Context,
		new_value: unknown
	): Promise<ValidationResult> {
		const names = (new_value as JDDocument).map(
			(item) => item.component_name
		);
		if (this.allowedComponents !== null) {
			const whitelist = this.allowedComponents;
			const names_valid = names.every((name) =>
				whitelist.includes(name.toString())
			);

			if (!names_valid) {
				return Promise.resolve(
					Field.invalid("Some of the components are not allowed here")
				);
			}
		}
		return Promise.resolve(Field.valid());
	}

	public getAllowedComponents(): string[] | null {
		return this.allowedComponents;
	}

	// we do not need parsed TextValues here
	async decode(
		_context: Context,
		storage_value: any
	): Promise<{ component_name: TextValue; args: Record<string, unknown> }[]> {
		return (
			(storage_value as unknown as {
				component_name: TextValue;
				args: Record<string, unknown>;
			}[]) || []
		);
	}
}
