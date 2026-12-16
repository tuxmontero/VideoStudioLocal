import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';

/**
 * Ajustes de la aplicación (clave/valor). Aquí vivirán la ruta de FFmpeg,
 * los presets por defecto, la concurrencia de carriles y el flag force_cpu.
 */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('value_json').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export type Setting = typeof settings.$inferSelect;
export type NewSetting = typeof settings.$inferInsert;