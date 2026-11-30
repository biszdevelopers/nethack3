import { describe, expect, it } from "vitest";
import { ConflictError } from "../../core/errors.js";
import { assertLoginSessionBinding } from "../login-service.js";

const firstUser = "11111111-1111-4111-8111-111111111111";
const secondUser = "22222222-2222-4222-8222-222222222222";

function conflictFrom(preLoginUserId: string | null, exists: boolean, authenticatedId: string) {
    try {
        assertLoginSessionBinding(preLoginUserId, exists, authenticatedId);
    } catch (error) {
        if (error instanceof ConflictError) {
            return error;
        }
        throw error;
    }
    throw new Error("Expected a login session binding conflict.");
}

describe("login session binding", () => {
    it("allows the callback when it matches the session that started the flow", () => {
        expect(() => assertLoginSessionBinding(firstUser, true, firstUser)).not.toThrow();
    });

    it("rejects a callback authenticated as a different user", () => {
        const error = conflictFrom(firstUser, true, secondUser);
        expect(error.statusCode).toBe(409);
        expect(error.message).toBe("This login flow belongs to a different session.");
    });

    it("treats a deleted pre-login user as a fresh login", () => {
        expect(() => assertLoginSessionBinding(firstUser, false, secondUser)).not.toThrow();
    });

    it("allows a flow that started without a signed-in session", () => {
        expect(() => assertLoginSessionBinding(null, true, secondUser)).not.toThrow();
    });
});
