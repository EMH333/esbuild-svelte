import { mount } from "svelte";
import { haha } from "./fun";
import Test from "./index.svelte";

mount(Test, { target: document.body });
console.log(haha());
