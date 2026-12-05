-- A friend-table hand is saved once for each account that played it, so a hand is unique per account, not per game.
-- DropIndex
DROP INDEX "hands_game_id_number_key";

-- CreateIndex
CREATE UNIQUE INDEX "hands_user_id_game_id_number_key" ON "hands"("user_id", "game_id", "number");
