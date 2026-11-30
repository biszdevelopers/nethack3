import { expect, test } from "@playwright/test";
import { FIXTURE, USERS } from "../support/e2e/config.js";
import { chooseOption, signIn } from "../support/e2e/app.js";
import { ownerQuery, ownerTenantQuery } from "../support/e2e/db.js";

test.describe("global administrator parity", () => {
    test.beforeAll(async () => {
        await ownerQuery(
            `insert into global_administrators (user_id, reason)
             values ($1, 'E2E global administrator parity')
             on conflict (user_id) do nothing`,
            [FIXTURE.organizerId],
        );
    });

    test.afterAll(async () => {
        await ownerQuery("delete from global_administrators where user_id = $1", [
            FIXTURE.organizerId,
        ]);
    });

    test("global administrator browses the platform directory and edition controls", async ({
        page,
    }) => {
        test.setTimeout(180_000);
        const teams = await ownerTenantQuery<{ count: string }>(
            FIXTURE.organizationId,
            "select count(*)::text as count from teams where organization_id = $1 and edition_id = $2",
            [FIXTURE.organizationId, FIXTURE.editionId],
        );
        test.skip(
            Number(teams[0]?.count ?? "0") < 2,
            "The fixture edition holds fewer than two teams; selecting two would require creating or deleting shared fixtures.",
        );

        await signIn(page, USERS.organizer);

        await test.step("open the platform directory and read a seeded account", async () => {
            await page.goto("/admin");
            await expect(
                page.getByRole("heading", { name: "Administration", level: 1 }),
            ).toBeVisible();
            await expect(page.getByRole("heading", { name: "Platform directory" })).toBeVisible();

            await page.getByLabel("Search by name or email").fill("participant@fixture.invalid");
            await page.getByRole("button", { name: "Search", exact: true }).click();

            const row = page.getByRole("row", {
                name: /Fixture Participant.*participant@fixture\.invalid/,
            });
            await expect(row).toBeVisible();
            await expect(row.getByText("Member", { exact: true })).toBeVisible();

            await row.getByRole("button", { name: "View" }).click();
            const dialog = page.getByRole("dialog");
            await expect(
                dialog.getByRole("heading", { name: "Fixture Participant" }),
            ).toBeVisible();
            await expect(dialog.getByRole("heading", { name: "Organizations" })).toBeVisible();
            await expect(
                dialog.getByText("Example Workspace (development fixture) - participant (active)"),
            ).toBeVisible();
            await expect(dialog.getByRole("heading", { name: "Teams" })).toBeVisible();
            await expect(
                dialog.getByText("Fixture Team - Fixture Build Weekend (current)"),
            ).toBeVisible();
            await page.keyboard.press("Escape");
            await expect(dialog).toBeHidden();
        });

        await test.step("select two edition teams without deleting fixtures", async () => {
            await page.goto("/admin/teams");
            await expect(page.getByRole("heading", { name: "Teams", level: 1 })).toBeVisible();
            await chooseOption(page.getByLabel("Competition edition"), FIXTURE.editionName);
            await expect(page.getByRole("row", { name: /Fixture Team/ })).toBeVisible();
            await expect(page.getByRole("row", { name: /Fixture Author Team/ })).toBeVisible();

            const deleteSelected = page.getByRole("button", { name: "Delete selected" });
            await expect(deleteSelected).toBeDisabled();

            await page.getByLabel("Select team Fixture Team").click();
            await page.getByLabel("Select team Fixture Author Team").click();

            await expect(page.getByText("2 selected")).toBeVisible();
            await expect(deleteSelected).toBeEnabled();
        });

        await test.step("see the edition danger zone", async () => {
            await page.goto(`/competitions/manage?edition=${FIXTURE.editionId}`);
            await expect(
                page.getByRole("heading", { name: "Competition management", level: 1 }),
            ).toBeVisible({ timeout: 30_000 });
            await expect(page.getByRole("heading", { name: "Danger zone" })).toBeVisible();
            await expect(page.getByText("Delete this edition", { exact: true })).toBeVisible();
            await expect(page.getByRole("button", { name: "Delete edition" })).toBeVisible();
        });
    });
});
