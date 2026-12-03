let user = {};

document.addEventListener("DOMContentLoaded", async function () {
    user = await checkLogin();

    if (!user) {
        window.location.href = '/about';
    }

    displayUser();

});

// ----------------------------------
// dashboardAuthors.js content bellow
// ----------------------------------

const authorForm = document.getElementById('author-management-form');

authorForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    const formData = new FormData(this);
    const authorName = formData.get('author-name');
    const authorBio = formData.get('author-bio');

    try {
        const response = await fetch(api + '/library/manage/author/new', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'authorization': getCookie('sessionToken')
            },
            body: JSON.stringify({
                name: authorName,
                bio: authorBio,
            })
        });

        if (response.ok) {
            showNotification('Author created successfully!', 'success');
        } else {
            showNotification('Failed to create author.', 'error');
        }
    } catch (error) {
        console.log(error)
        showNotification('An error occurred while creating the author.', 'error');
    }
});
