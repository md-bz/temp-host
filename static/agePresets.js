for (const btn of document.querySelectorAll("[data-age]")) {
    btn.addEventListener("click", () => {
        const form = btn.closest("form");
        form.querySelector("[name=age]").value = btn.dataset.age;
    });
}
