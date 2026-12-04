import { describe, it, expect } from "vitest";
import { buildSystemPrompt, getWeatherKey, type WeatherData } from "./system-prompt";

const weather = (temp: number, description = "clear sky"): WeatherData => ({ temp, feels_like: temp, description, humidity: 50 });

describe("getWeatherKey", () => {
  it("returns 'none' without weather", () => {
    expect(getWeatherKey(null)).toBe("none");
    expect(getWeatherKey(undefined)).toBe("none");
  });

  it.each([
    [95, "hot"],
    [86, "hot"],
    [85, "warm"],
    [76, "warm"],
    [75, "mild"],
    [55, "mild"],
    [54, "chilly"],
    [40, "chilly"],
    [39, "cold"],
    [10, "cold"],
  ])("%i°F is %s", (temp, band) => {
    expect(getWeatherKey(weather(temp))).toBe(band);
  });

  it("adds a rain marker for rainy descriptions", () => {
    expect(getWeatherKey(weather(60, "light rain"))).toBe("mild-rain");
    expect(getWeatherKey(weather(90, "thunderstorm"))).toBe("hot-rain");
    expect(getWeatherKey(weather(60, "clear sky"))).toBe("mild");
  });

  it("gives the same key to temperatures that get the same advice", () => {
    expect(getWeatherKey(weather(88))).toBe(getWeatherKey(weather(99)));
    expect(getWeatherKey(weather(88))).not.toBe(getWeatherKey(weather(30)));
  });
});

describe("buildSystemPrompt weather advice", () => {
  const weatherLine = async (w: WeatherData) =>
    (await buildSystemPrompt("en", w)).split("\n").find((l) => l.startsWith("Weather:"));

  it("keeps the advice that matches each band", async () => {
    expect(await weatherLine(weather(95))).toContain("STRONGLY prefer cold drinks");
    expect(await weatherLine(weather(80))).toContain("Prefer lighter meals");
    expect(await weatherLine(weather(45))).toContain("Prefer warm/comfort food");
    expect(await weatherLine(weather(30))).toContain("STRONGLY prefer hot soups");
  });

  it("gives no advice for mild dry weather and adds the rain note when it rains", async () => {
    expect(await weatherLine(weather(65))).toBe("Weather: 65°F, feels like 65°F, clear sky.");
    expect(await weatherLine(weather(65, "light rain"))).toContain("It's rainy");
  });
});
