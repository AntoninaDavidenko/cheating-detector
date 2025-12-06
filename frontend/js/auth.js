const SUPABASE_URL = 'https://nyzdsemhdbodgguorijp.supabase.co';  // БЕЗ слеша в конце!
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im55emRzZW1oZGJvZGdndW9yaWpwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjQwNTEwMzUsImV4cCI6MjA3OTYyNzAzNX0.glpsnYv3Th_i-HxUucR4DV5mgeKI0wWg_REY645MBmc';

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

async function registerUser(email, password, username) {
    try {
        const { data, error } = await supabaseClient.auth.signUp({
            email: email,
            password: password,
            options: {
                data: {
                    username: username,
                    role: 'user'
                }
            }
        });

        if (error) throw error;

        return { success: true, user: data.user };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

async function loginUser(email, password) {
    try {
        const { data, error } = await supabaseClient.auth.signInWithPassword({
            email: email,
            password: password
        });

        if (error) throw error;

        const { data: profile } = await supabaseClient
            .from('user_profiles')
            .select('role, username')
            .eq('id', data.user.id)
            .single();

        return {
            success: true,
            user: {
                ...data.user,
                role: profile?.role || 'user',
                username: profile?.username || data.user.email
            }
        };
    } catch (error) {
        return { success: false, error: error.message };
    }
}

async function logoutUser() {
    const { error } = await supabaseClient.auth.signOut();
    if (!error) {
        window.location.href = 'login.html';
    }
}

async function getCurrentUser() {
    const { data: { user } } = await supabaseClient.auth.getUser();

    if (!user) return null;

    const { data: profile } = await supabaseClient
        .from('user_profiles')
        .select('role, username')
        .eq('id', user.id)
        .single();

    return { ...user, ...profile };
}

async function requireAuth() {
    const user = await getCurrentUser();
    if (!user) {
        window.location.href = 'login.html';
        return null;
    }
    return user;
}